/** @jest-environment node */
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import os from 'os';
import { spawnSync } from 'child_process';

// Security-shape guards for the articles check (.github/workflows/articles-check.yml) and the checker's
// managed permission policy (.github/articles-check/managed-settings.json).
const WORKFLOW_PATH = ['.github', 'workflows', 'articles-check.yml'];
const ISSUE_AGENT_PATH = ['.github', 'workflows', 'issue-agent.yml'];
const POLICY_PATH = ['.github', 'articles-check', 'managed-settings.json'];
const JOB = 'check';
const MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5'];
const PINNED_ACTION = /^anthropics\/claude-code-action@[0-9a-f]{40}$/;

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
  'continue-on-error'?: boolean;
  'timeout-minutes'?: number;
  [key: string]: unknown;
};
type Job = {
  if?: string;
  runs?: unknown;
  'runs-on'?: string;
  'timeout-minutes'?: number;
  env?: Record<string, string>;
  steps?: Step[];
  permissions?: Record<string, string>;
  [key: string]: unknown;
};
type Workflow = {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs?: Record<string, Job>;
  [key: string]: unknown;
};
type Policy = {
  allowManagedPermissionRulesOnly?: boolean;
  permissions?: {
    allow?: string[];
    deny?: string[];
    denyInsteadOfPrompting?: boolean;
  };
  sandbox?: { enabled?: boolean };
  [key: string]: unknown;
};

let wf: Workflow;
let raw = '';

function readRepoFile(parts: string[]): string {
  return fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8');
}

function bodyText(): string {
  return raw
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n');
}

function job(): Job {
  const j = wf.jobs?.[JOB];
  if (!j) throw new Error(`workflow job "${JOB}" not found`);
  return j;
}

function steps(): Step[] {
  return job().steps ?? [];
}

function stepById(id: string): Step {
  const s = steps().find((x) => x.id === id);
  if (!s) throw new Error(`job "${JOB}" has no step with id "${id}"`);
  return s;
}

function stepUsing(prefix: string): Step {
  const s = steps().find((x) => (x.uses ?? '').startsWith(prefix));
  if (!s) throw new Error(`no step uses ${prefix}`);
  return s;
}

function claudeArgs(): string {
  return String(stepById('claude').with?.claude_args ?? '');
}

function policy(): Policy {
  return JSON.parse(readRepoFile(POLICY_PATH)) as Policy;
}

// Inputs of the reusable call (workflow_call) and of a hand-started run (workflow_dispatch).
function callInputs(): Record<string, { required?: boolean; type?: string }> {
  return ((wf.on?.workflow_call as { inputs?: Record<string, { required?: boolean; type?: string }> } | undefined)?.inputs ??
    {}) as Record<string, { required?: boolean; type?: string }>;
}

function dispatchInputs(): Record<string, { required?: boolean; type?: string; default?: string; options?: string[] }> {
  const d = wf.on?.workflow_dispatch as
    | { inputs?: Record<string, { required?: boolean; type?: string; default?: string; options?: string[] }> }
    | undefined;
  return d?.inputs ?? {};
}

describe('articles-check workflow', () => {
  beforeAll(() => {
    raw = readRepoFile(WORKFLOW_PATH);
    wf = yaml.load(raw) as Workflow;
  });

  describe('triggers and inputs', () => {
    it('is reusable (workflow_call) and can be started by hand (workflow_dispatch), and nothing else', () => {
      expect(Object.keys(wf.on ?? {}).sort()).toEqual(['workflow_call', 'workflow_dispatch']);
    });

    it('workflow_call takes ref (required) and pr, and the Claude token as a required secret', () => {
      const inputs = callInputs();
      const secrets = (wf.on?.workflow_call as { secrets?: Record<string, { required?: boolean }> }).secrets ?? {};
      expect({
        ref: inputs.ref,
        pr: inputs.pr,
        secrets: Object.keys(secrets),
        tokenRequired: secrets.CLAUDE_CODE_OAUTH_TOKEN?.required,
      }).toMatchObject({
        ref: { required: true, type: 'string' },
        pr: { required: false, type: 'string' },
        secrets: ['CLAUDE_CODE_OAUTH_TOKEN'],
        tokenRequired: true,
      });
    });

    it('workflow_call has an optional slugs string input, so the sync can name the articles it practises on', () => {
      expect(callInputs().slugs).toMatchObject({ type: 'string' });
      expect(callInputs().slugs?.required ?? false).toBe(false);
    });

    it('workflow_dispatch offers ref (default articles/sync), pr, slugs, and a sonnet/opus model choice defaulting to sonnet', () => {
      const inputs = dispatchInputs();
      expect({
        ref: inputs.ref,
        pr: inputs.pr?.required ?? false,
        slugs: inputs.slugs?.required ?? false,
        model: inputs.model,
      }).toMatchObject({
        ref: { required: true, type: 'string', default: 'articles/sync' },
        pr: false,
        slugs: false,
        model: { required: false, type: 'choice', default: 'sonnet', options: ['sonnet', 'opus'] },
      });
    });

    it('run-name shows the model, sonnet by default', () => {
      expect(String(wf['run-name'] ?? '')).toContain("inputs.model || 'sonnet'");
    });
  });

  describe('model allowlist', () => {
    it('the only Claude model IDs in the file are the two allowed ones', () => {
      const ids = [...new Set(raw.match(/claude-(?:sonnet|opus|haiku)[\w.-]*/g) ?? [])].sort();
      expect(ids).toEqual([...MODELS].sort());
    });

    it('the inputs step maps sonnet and opus, and rejects anything else', () => {
      const run = stepById('inputs').run ?? '';
      expect({
        sonnet: run.includes('sonnet) echo "model=claude-sonnet-5-5"'),
        opus: run.includes('opus) echo "model=claude-opus-5-5"'),
        rejects: run.includes('model must be sonnet or opus') && run.includes('exit 1'),
      }).toEqual({ sonnet: true, opus: true, rejects: true });
    });

    it('the claude step takes its model from the inputs step output, never from inputs.model directly', () => {
      const args = claudeArgs();
      expect({
        usesOutput: args.includes('--model ${{ steps.inputs.outputs.model }}'),
        directInput: /inputs\.model/.test(args),
      }).toEqual({ usesOutput: true, directInput: false });
    });
  });

  describe('checkout and credentials', () => {
    it('checkout keeps no credentials (persist-credentials false) and reads the branch to check', () => {
      const checkout = stepUsing('actions/checkout@');
      expect({
        persist: checkout.with?.['persist-credentials'],
        ref: checkout.with?.ref,
      }).toEqual({ persist: false, ref: '${{ inputs.ref }}' });
    });

    it('the workflow grants no token scope; the job holds exactly contents write and pull-requests write', () => {
      expect({ top: wf.permissions, job: job().permissions }).toEqual({
        top: {},
        job: { contents: 'write', 'pull-requests': 'write' },
      });
    });

    it('the checker action gets github.token only as its github_token input, and GH_TOKEN is not in the job env', () => {
      expect({
        claudeInput: stepById('claude').with?.github_token,
        jobEnvHasToken: 'GH_TOKEN' in (job().env ?? {}),
      }).toEqual({ claudeInput: '${{ github.token }}', jobEnvHasToken: false });
    });
  });

  describe('the claude step', () => {
    it('is continue-on-error (the report says what happened) with a step timeout', () => {
      const claude = stepById('claude');
      expect({
        continueOnError: claude['continue-on-error'],
        timeout: claude['timeout-minutes'],
      }).toEqual({ continueOnError: true, timeout: 10 });
    });

    it('is pinned to the same full-SHA claude-code-action as the issue agent', () => {
      const here = stepById('claude').uses ?? '';
      const issueAgent = yaml.load(readRepoFile(ISSUE_AGENT_PATH)) as Workflow;
      const issueClaude = (issueAgent.jobs?.agent?.steps ?? []).find((s) => s.id === 'claude');
      expect({
        pinned: PINNED_ACTION.test(here),
        sameAsIssueAgent: here === issueClaude?.uses,
      }).toEqual({ pinned: true, sameAsIssueAgent: true });
    });

    it('passes the OAuth token from the secret and the built-in github token, nothing else', () => {
      const claude = stepById('claude');
      expect({
        oauth: claude.with?.claude_code_oauth_token,
        github: claude.with?.github_token,
      }).toEqual({
        oauth: '${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}',
        github: '${{ github.token }}',
      });
    });

    it('caps turns and uses the checker permission mode', () => {
      const args = claudeArgs();
      expect({
        maxTurns: /--max-turns 12\b/.test(args),
        permissionMode: args.includes('--permission-mode default'),
        dangerous: /--dangerously|bypassPermissions|acceptEdits/.test(args),
      }).toEqual({ maxTurns: true, permissionMode: true, dangerous: false });
    });

    it('--json-schema is valid JSON requiring articles[], each with slug, notes_checked and findings', () => {
      const match = /--json-schema '(\{.*\})'/.exec(claudeArgs());
      expect(match).not.toBeNull();
      const schema = JSON.parse(match?.[1] ?? 'null') as {
        required?: string[];
        properties?: { articles?: { type?: string; items?: { required?: string[]; properties?: Record<string, { type?: string }> } } };
      };
      const article = schema.properties?.articles?.items;
      expect({
        required: schema.required,
        articlesType: schema.properties?.articles?.type,
        itemRequired: article?.required,
        notesCheckedType: article?.properties?.notes_checked?.type,
        findingsType: article?.properties?.findings?.type,
      }).toEqual({
        required: ['articles'],
        articlesType: 'array',
        itemRequired: ['slug', 'notes_checked', 'findings'],
        notesCheckedType: 'integer',
        findingsType: 'array',
      });
    });

    it('each finding requires where, note_says, article_says, problem and fix (the checker must give a correction)', () => {
      const match = /--json-schema '(\{.*\})'/.exec(claudeArgs());
      const schema = JSON.parse(match?.[1] ?? 'null') as {
        properties?: { articles?: { items?: { properties?: { findings?: { items?: { required?: string[] } } } } } };
      };
      expect(schema.properties?.articles?.items?.properties?.findings?.items?.required).toEqual([
        'where',
        'note_says',
        'article_says',
        'problem',
        'fix',
      ]);
    });

    it('the prompt names only the check file and the slugs the prepare step printed', () => {
      const prompt = String(stepById('claude').with?.prompt ?? '');
      expect({
        slugs: prompt.includes('SLUGS: ${{ steps.prepare.outputs.slugs }}'),
        checkFile: prompt.includes('.github/articles-check/check.md'),
      }).toEqual({ slugs: true, checkFile: true });
    });

    it('runs only when there is something to check', () => {
      expect(stepById('claude').if).toBe("steps.prepare.outputs.slugs != ''");
    });
  });

  describe('the nothing-to-check step', () => {
    const STEP_NAME = 'Nothing to check';

    function nothingStep(): Step {
      const s = steps().find((x) => x.name === STEP_NAME);
      if (!s) throw new Error(`no step named "${STEP_NAME}"`);
      return s;
    }

    // Runs the step's script the way Actions does (bash -eo pipefail), with a fake gh that logs its argv.
    function runNothing(pr: string): { status: number | null; calls: string[]; summary: string } {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-'));
      try {
        const bin = path.join(dir, 'bin');
        fs.mkdirSync(bin);
        const calls = path.join(dir, 'calls.log');
        const summary = path.join(dir, 'summary.md');
        fs.writeFileSync(path.join(bin, 'gh'), '#!/usr/bin/env bash\nprintf "gh %s\\n" "$*" >> "$CALLS_LOG"\n', {
          mode: 0o755,
        });
        const result = spawnSync('bash', ['-eo', 'pipefail', '-c', nothingStep().run ?? ''], {
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            CALLS_LOG: calls,
            GITHUB_STEP_SUMMARY: summary,
            NODE_ENV: 'test',
            PR: pr,
            RUN_URL: 'https://example.test/run/1',
          },
        });
        return {
          status: result.status,
          calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.length > 0) : [],
          summary: fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '',
        };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    it('comments on the PR only when PR is set, and always writes the same line to the summary', () => {
      const withPr = runNothing('42');
      const noPr = runNothing('');
      expect({
        withPrStatus: withPr.status,
        withPrCalls: withPr.calls,
        noPrStatus: noPr.status,
        noPrCalls: noPr.calls,
      }).toEqual({
        withPrStatus: 0,
        withPrCalls: [expect.stringMatching(/^gh pr comment 42 --body Checker: nothing to check\. /)],
        noPrStatus: 0,
        noPrCalls: [],
      });
      expect(withPr.summary).toContain('Checker: nothing to check.');
      expect(noPr.summary).toContain('Checker: nothing to check.');
    });

    it('never interpolates a ${{ }} expression in its script (values reach it through env)', () => {
      expect(/\$\{\{/.test(nothingStep().run ?? '')).toBe(false);
    });
  });

  describe('the report step', () => {
    it('gets the SLUGS prepare.sh actually handed the checker, overriding the job-level input', () => {
      const report = steps().find((s) => (s.run ?? '').includes('report.sh'));
      expect({
        reportSlugs: report?.env?.SLUGS,
        jobSlugs: job().env?.SLUGS,
      }).toEqual({
        reportSlugs: '${{ steps.prepare.outputs.slugs }}',
        jobSlugs: '${{ inputs.slugs }}',
      });
    });

    it('runs on always() and only when there was something to check', () => {
      const report = steps().find((s) => (s.run ?? '').includes('report.sh'));
      expect({
        found: report !== undefined,
        if: report?.if,
      }).toEqual({
        found: true,
        if: "always() && steps.prepare.outputs.slugs != ''",
      });
    });

    it('hands the step outputs to report.sh through env, not through the script text', () => {
      const report = steps().find((s) => (s.run ?? '').includes('report.sh')) ?? {};
      expect({
        structured: report.env?.STRUCTURED,
        exec: report.env?.EXEC,
        model: report.env?.MODEL,
      }).toEqual({
        structured: '${{ steps.claude.outputs.structured_output }}',
        exec: '${{ steps.claude.outputs.execution_file }}',
        model: '${{ steps.inputs.outputs.name }}',
      });
    });
  });

  describe('script injection', () => {
    it('no run: script interpolates an expression (inputs, steps or github context); values travel through env', () => {
      const offending = steps()
        .filter((s) => s.run !== undefined)
        .filter((s) => /\$\{\{/.test(s.run ?? ''))
        .map((s) => s.name ?? s.id ?? '?');
      expect({ offending }).toEqual({ offending: [] });
    });

    it('no run: script interpolates a workflow input directly', () => {
      const offending = steps()
        .map((s) => s.run ?? '')
        .filter((r) => /\$\{\{\s*inputs\./.test(r));
      expect({ offending }).toEqual({ offending: [] });
    });

    it('the job-level env carries the inputs for the scripts', () => {
      const env = job().env ?? {};
      expect({ pr: env.PR, slugs: env.SLUGS, model: env.MODEL_INPUT }).toEqual({
        pr: '${{ inputs.pr }}',
        slugs: '${{ inputs.slugs }}',
        model: "${{ inputs.model || 'sonnet' }}",
      });
    });

    it('the PR number is checked as numeric before anything else uses it', () => {
      const run = stepById('inputs').run ?? '';
      expect(run).toContain('pr must be a number');
      expect(run).toMatch(/\^\[0-9\]\+\$/);
    });
  });

  describe('policy install', () => {
    it('installs the checker policy as managed settings before the claude step runs', () => {
      const install = steps().find((s) => (s.run ?? '').includes('/etc/claude-code/managed-settings.json'));
      const idx = steps().indexOf(install ?? {});
      expect({
        found: install !== undefined,
        before: idx >= 0 && idx < steps().findIndex((s) => s.id === 'claude'),
        source: (install?.run ?? '').includes('.github/articles-check/managed-settings.json'),
      }).toEqual({ found: true, before: true, source: true });
    });
  });

  describe('applying, testing and pushing the corrections', () => {
    const scriptOf = (id: string): string => stepById(id).run ?? '';
    const idxOf = (id: string): number => steps().findIndex((s) => s.id === id);
    const ghTokenSteps = (): string[] => steps().filter((s) => 'GH_TOKEN' in (s.env ?? {})).map((s) => s.id ?? s.name ?? '?');

    it('the job env has no GH_TOKEN; only the steps that comment or push carry it', () => {
      expect({ jobEnv: 'GH_TOKEN' in (job().env ?? {}), steps: ghTokenSteps() }).toEqual({
        jobEnv: false,
        steps: ['Nothing to check', 'push', 'Report'],
      });
    });

    it('the claude step and the test step have no GH_TOKEN in their environment', () => {
      expect({
        claude: 'GH_TOKEN' in (stepById('claude').env ?? {}),
        test: 'GH_TOKEN' in (stepById('test').env ?? {}),
      }).toEqual({ claude: false, test: false });
    });

    it('the test step runs only when something was applied, and refuses main before installing or running anything', () => {
      const run = scriptOf('test');
      expect({
        if: stepById('test').if,
        mainGuard: run.indexOf('"$REF" == "main"') >= 0 && run.indexOf('"$REF" == "main"') < run.indexOf('npm ci'),
        notOnMain: run.includes('result=not_on_main'),
      }).toEqual({
        if: 'steps.apply.outputs.applied > 0',
        mainGuard: true,
        notOnMain: true,
      });
    });

    it('the test step installs without scripts and runs the related jest tests, and says ok, tests_failed or not_on_main', () => {
      const run = scriptOf('test');
      expect({
        install: run.includes('npm ci --ignore-scripts'),
        jest: run.includes('npx jest --findRelatedTests lib/articles.ts content/articles.json content/article-notes.json'),
        results: ['result=ok', 'result=tests_failed', 'result=not_on_main'].filter((r) => !run.includes(r)),
        outputs: run.includes('echo "result=$result" >> "$GITHUB_OUTPUT"'),
      }).toEqual({ install: true, jest: true, results: [], outputs: true });
    });

    it('the test step restores content/ unless the result is ok, so a failed test leaves nothing to push', () => {
      expect(scriptOf('test')).toMatch(/if \[\[ "\$result" != ok \]\]; then git checkout -q -- content\/; fi/);
    });

    it('the push step runs only after the test step reports ok', () => {
      expect(stepById('push').if).toBe("steps.test.outputs.result == 'ok'");
      expect(idxOf('test')).toBeLessThan(idxOf('push'));
    });

    it('the push step carries the token and the applied count through env, and never interpolates an expression', () => {
      const push = stepById('push');
      expect({
        token: push.env?.GH_TOKEN,
        count: push.env?.APPLIED_COUNT,
        expressions: /\$\{\{/.test(scriptOf('push')),
      }).toEqual({ token: '${{ github.token }}', count: '${{ steps.apply.outputs.applied }}', expressions: false });
    });

    it('the push step guards main again before it commits or pushes', () => {
      const run = scriptOf('push');
      const guard = run.indexOf('"$REF" == "main"');
      expect({
        guardPresent: guard >= 0,
        beforeCommit: guard >= 0 && guard < run.indexOf('git commit'),
        beforePush: guard >= 0 && guard < run.indexOf('git -c http'),
        nothingPushesToMain: ['git push origin main', 'HEAD:main'].filter((p) => raw.includes(p)),
        refFromEnv: job().env?.REF,
      }).toEqual({
        guardPresent: true,
        beforeCommit: true,
        beforePush: true,
        nothingPushesToMain: [],
        refFromEnv: '${{ inputs.ref }}',
      });
    });

    it('the push goes to the branch the job checked out, with the token only on that one command', () => {
      const run = scriptOf('push');
      expect({
        pushesToRef: run.includes('push -q origin "HEAD:refs/heads/$REF"'),
        tokenOnlyOnPush: run.split('\n').filter((l) => l.includes('extraheader')).length,
        checkoutPersists: stepUsing('actions/checkout@').with?.['persist-credentials'],
      }).toEqual({ pushesToRef: true, tokenOnlyOnPush: 1, checkoutPersists: false });
    });

    it('the push step is the only step that pushes', () => {
      const pushers = steps()
        .filter((s) => /\bgit\b[^\n]*\bpush\b/.test(s.run ?? '') || /extraheader/.test(s.run ?? ''))
        .map((s) => s.id ?? s.name ?? '?');
      expect(pushers).toEqual(['push']);
    });

    it('the commit stages only the two content files the corrections touch', () => {
      const run = scriptOf('push');
      expect(run).toContain('git add content/articles.json content/article-notes.json');
      expect(run).not.toMatch(/git add (-A|--all|\.(\s|$))/);
    });

    it('the claude step comes before the apply, test and push steps', () => {
      const claude = idxOf('claude');
      expect({
        apply: idxOf('apply') > claude,
        test: idxOf('test') > claude,
        push: idxOf('push') > claude,
      }).toEqual({ apply: true, test: true, push: true });
    });

    it('apply runs only when the checker produced an answer', () => {
      expect(stepById('apply').if).toBe(
        "always() && steps.prepare.outputs.slugs != '' && steps.claude.outputs.structured_output != ''",
      );
    });

    it('the report reads the push result, or the test result when nothing was pushed', () => {
      const report = steps().find((s) => (s.run ?? '').includes('report.sh'));
      expect(report?.env?.PUSH_RESULT).toBe('${{ steps.push.outputs.result || steps.test.outputs.result }}');
    });

    it('the apply step gets the checker answer and the slugs through env, and writes its results outside the repo', () => {
      const apply = stepById('apply');
      expect({
        structured: apply.env?.STRUCTURED,
        slugs: apply.env?.SLUGS,
        out: apply.run,
      }).toEqual({
        structured: '${{ steps.claude.outputs.structured_output }}',
        slugs: '${{ steps.prepare.outputs.slugs }}',
        out: 'OUT="$RUNNER_TEMP/articles-check-applied.json" node .github/articles-check/apply.mjs >> "$GITHUB_OUTPUT"',
      });
    });

    it('the apply, test and push scripts interpolate no ${{ }} expression (values travel through env)', () => {
      const offending = ['apply', 'test', 'push'].filter((id) => /\$\{\{/.test(scriptOf(id)));
      expect(offending).toEqual([]);
    });
  });

  it('header comment says the check never blocks the PR, pushes never go to main, and it runs on the Claude subscription', () => {
    const comments = raw.split('\n').filter((l) => l.startsWith('#')).join('\n');
    expect(comments).toMatch(/never blocks the PR/);
    expect(comments).toMatch(/never main/);
    expect(comments).toMatch(/CLAUDE_CODE_OAUTH_TOKEN/);
    expect(bodyText()).toContain('name: Articles check');
  });
});

describe('articles-check managed-settings.json', () => {
  it('makes this file the only source of permission rules, and denies instead of prompting', () => {
    const p = policy();
    expect({
      onlyManaged: p.allowManagedPermissionRulesOnly,
      denyInsteadOfPrompting: p.permissions?.denyInsteadOfPrompting,
    }).toEqual({ onlyManaged: true, denyInsteadOfPrompting: true });
  });

  it('denies the shell, edits, web, search, subagents and .git, and the env, ssh, aws and proc paths', () => {
    const deny = policy().permissions?.deny ?? [];
    const required = [
      'Bash',
      'Edit',
      'Write',
      'NotebookEdit',
      'WebFetch',
      'WebSearch',
      'Agent',
      'Glob',
      'Grep',
      'Read(**/.git/**)',
      'Read(//proc/**)',
      'Read(**/.env)',
      'Read(**/.env.*)',
      'Read(~/.ssh/**)',
      'Read(~/.aws/**)',
    ];
    expect({ missing: required.filter((r) => !deny.includes(r)) }).toEqual({ missing: [] });
  });

  it('allows reading only the prepared folder and the checker instructions', () => {
    expect(policy().permissions?.allow).toEqual(['Read(.articles-check/**)', 'Read(.github/articles-check/check.md)']);
  });

  it('records that the checker runs with the sandbox off (Bash is denied, so the sandbox has nothing to guard)', () => {
    // Flagged in the report: the sandbox is off on purpose here; this pins it so a change is a conscious one.
    expect(policy().sandbox?.enabled).toBe(false);
  });
});
