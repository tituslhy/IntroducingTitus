/** @jest-environment node */
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { DISPATCH_SOURCE, triggerArticlesSync } from '../lib/articles-sync-trigger';

// Security-shape guards for the daily articles sync workflow.
const WORKFLOW_PATH = ['.github', 'workflows', 'articles-sync.yml'];
const JOB = 'sync';
const SECRET_NAME = 'OPENAI_API_KEY';
const SECRET_EXPR = '${{ secrets.OPENAI_API_KEY }}';
const SECRET_REF = /secrets\.OPENAI_API_KEY\s*\}\}/;
const LANGSMITH_SECRET_NAME = 'LANGSMITH_API_KEY';
const LANGSMITH_SECRET_EXPR = '${{ secrets.LANGSMITH_API_KEY }}';
const LANGSMITH_SECRET_REF = /secrets\.LANGSMITH_API_KEY\s*\}\}/;
const ALLOWED_SECRETS = [SECRET_NAME, LANGSMITH_SECRET_NAME, 'GITHUB_TOKEN'];
// The Claude token goes to the reusable articles check (job `check`) and nowhere else.
const CHECK_JOB = 'check';
const CHECK_SECRET_NAME = 'CLAUDE_CODE_OAUTH_TOKEN';
const CHECK_SECRET_EXPR = '${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}';
const CHECK_WORKFLOW = './.github/workflows/articles-check.yml';
const FORBIDDEN_PUSHES = ['git push origin main', 'HEAD:main', 'git push origin HEAD:refs/heads/main'];

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
  'continue-on-error'?: boolean;
  [key: string]: unknown;
};
type Job = {
  if?: string;
  needs?: string;
  uses?: string;
  with?: Record<string, string>;
  secrets?: Record<string, string> | string;
  steps?: Step[];
  outputs?: Record<string, string>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  env?: Record<string, string>;
  permissions?: Record<string, string>;
  [key: string]: unknown;
};
type Workflow = {
  on?: unknown;
  jobs?: Record<string, Job>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  permissions?: Record<string, string>;
  [key: string]: unknown;
};

let wf: Workflow;
let raw = '';

function readRepoFile(parts: string[]): string {
  return fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8');
}

// js-yaml may parse the unquoted `on` key as boolean true (YAML 1.1); accept either.
function triggers(w: Workflow): Record<string, unknown> {
  return ((w.on ?? (w as Record<string, unknown>)['true']) ?? {}) as Record<string, unknown>;
}

function jobsOf(): Record<string, Job> {
  return wf.jobs ?? {};
}

function syncJob(): Job {
  const j = wf.jobs?.[JOB];
  if (!j) throw new Error(`workflow job "${JOB}" not found`);
  return j;
}

function steps(): Step[] {
  return syncJob().steps ?? [];
}

function allSteps(): Step[] {
  return syncJob().steps ?? [];
}

function runOf(s: Step): string {
  return s.run ?? '';
}

function ifOf(s: Step): string {
  return s.if ?? '';
}

function stepById(id: string): Step {
  const s = steps().find((x) => x.id === id);
  if (!s) throw new Error(`job "${JOB}" has no step with id "${id}"`);
  return s;
}

function findStep(pred: (s: Step) => boolean, what: string): Step {
  const s = steps().find(pred);
  if (!s) throw new Error(`no step found for: ${what}`);
  return s;
}

// Non-comment lines of the file, so header comments do not count as workflow text.
function bodyText(): string {
  return raw
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n');
}

function misses(text: string, needles: string[]): string[] {
  return needles.filter((n) => !text.includes(n));
}

// Ids of the steps whose serialised form contains the needle.
function stepIdsContaining(needle: RegExp): (string | undefined)[] {
  return allSteps()
    .filter((s) => needle.test(JSON.stringify(s)))
    .map((s) => s.id);
}

function countIn(text: string, needle: RegExp): number {
  return text.match(new RegExp(needle.source, 'g'))?.length ?? 0;
}

describe('articles-sync workflow', () => {
  beforeAll(() => {
    raw = readRepoFile(WORKFLOW_PATH);
    wf = yaml.load(raw) as Workflow;
  });

  it('header comment explains the secret and the pretend_new practice input', () => {
    const firstLine = raw.split('\n')[0] ?? '';
    expect({
      startsWithHash: firstLine.startsWith('#'),
      missing: misses(raw.split('\n').filter((l) => l.startsWith('#')).join('\n'), [SECRET_NAME, 'pretend_new']),
    }).toEqual({ startsWithHash: true, missing: [] });
  });

  it('header comment gives the gh command for the OpenAI secret, not a longer name', () => {
    const comments = raw.split('\n').filter((l) => l.startsWith('#')).join('\n');
    expect({
      ghCommand: /gh secret set OPENAI_API_KEY(?!_)/.test(comments),
    }).toEqual({ ghCommand: true });
  });

  it('header comment mentions LANGSMITH_API_KEY and the personal-website project', () => {
    const comments = raw.split('\n').filter((l) => l.startsWith('#')).join('\n');
    expect({
      missing: misses(comments, [LANGSMITH_SECRET_NAME, 'personal-website']),
    }).toEqual({ missing: [] });
  });

  it('exactly two jobs: sync, then check (the reusable articles check)', () => {
    expect(Object.keys(wf.jobs ?? {})).toEqual([JOB, CHECK_JOB]);
  });

  it('triggers on a daily 00:17 UTC schedule and a manual dispatch with optional pretend_new and source inputs', () => {
    const t = triggers(wf);
    const schedule = t.schedule as { cron?: string }[] | undefined;
    const dispatch = t.workflow_dispatch as { inputs?: Record<string, { type?: string; required?: boolean }> } | undefined;
    const input = dispatch?.inputs?.pretend_new;
    const source = dispatch?.inputs?.source;
    expect({
      cron: schedule?.[0]?.cron,
      hasInput: input !== undefined,
      type: input?.type,
      required: input?.required ?? false,
      hasSourceInput: source !== undefined,
      sourceType: source?.type,
      sourceRequired: source?.required ?? false,
    }).toEqual({
      cron: '17 0 * * *',
      hasInput: true,
      type: 'string',
      required: false,
      hasSourceInput: true,
      sourceType: 'string',
      sourceRequired: false,
    });
  });

  it('workflow-level token permissions are empty, so no job inherits a write', () => {
    expect(wf.permissions).toEqual({});
  });

  it('the sync job declares exactly contents, pull-requests and issues write', () => {
    expect(jobsOf()[JOB]?.permissions).toEqual({
      contents: 'write',
      'pull-requests': 'write',
      issues: 'write',
    });
  });

  it('every job declares its own permissions block', () => {
    const missing = Object.entries(jobsOf())
      .filter(([, job]) => job.permissions === undefined)
      .map(([name]) => name);
    expect({ jobs: Object.keys(jobsOf()).length, missing }).toEqual({ jobs: 2, missing: [] });
  });

  it('concurrency group is articles-sync', () => {
    const group = (wf.concurrency ?? syncJob().concurrency)?.group;
    expect(group).toBe('articles-sync');
  });

  it('PRETEND reaches the shell only through job env from the pretend_new input', () => {
    expect(syncJob().env?.PRETEND).toBe('${{ inputs.pretend_new }}');
  });

  it('(1) no run string interpolates workflow inputs', () => {
    const offending = allSteps()
      .map(runOf)
      .filter((r) => r.includes('${{ inputs') || r.includes('${{ github.event.inputs'));
    expect({ offending }).toEqual({ offending: [] });
  });

  it('(2) the OpenAI secret appears in exactly one step: sync, mapped to OPENAI_API_KEY', () => {
    const body = bodyText();
    const syncStep = stepById('sync');
    expect({
      stepsWithSecret: stepIdsContaining(SECRET_REF),
      bodyOccurrences: countIn(body, SECRET_REF),
      envValue: syncStep.env?.OPENAI_API_KEY,
    }).toEqual({
      stepsWithSecret: ['sync'],
      bodyOccurrences: 1,
      envValue: SECRET_EXPR,
    });
  });

  it('(2) the LangSmith secret appears in exactly one step: sync, mapped to LANGSMITH_API_KEY', () => {
    const body = bodyText();
    const syncStep = stepById('sync');
    expect({
      stepsWithSecret: stepIdsContaining(LANGSMITH_SECRET_REF),
      bodyOccurrences: countIn(body, LANGSMITH_SECRET_REF),
      envValue: syncStep.env?.LANGSMITH_API_KEY,
    }).toEqual({
      stepsWithSecret: ['sync'],
      bodyOccurrences: 1,
      envValue: LANGSMITH_SECRET_EXPR,
    });
  });

  it('(2) the sync step env sets LANGSMITH_PROJECT and LANGSMITH_TRACING_V2 to plain values', () => {
    const env = stepById('sync').env ?? {};
    expect({
      LANGSMITH_PROJECT: env.LANGSMITH_PROJECT,
      LANGSMITH_TRACING_V2: String(env.LANGSMITH_TRACING_V2),
    }).toEqual({
      LANGSMITH_PROJECT: 'personal-website',
      LANGSMITH_TRACING_V2: 'true',
    });
  });

  describe('secrets and the check job', () => {
    const topLevel = (): Workflow => ({ ...wf, jobs: undefined });

    // Every secret a value references, e.g. `${{ secrets.X }}` anywhere inside it.
    function refsIn(value: unknown): string[] {
      return [...JSON.stringify(value ?? null).matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
    }

    it('OPENAI_API_KEY and LANGSMITH_API_KEY are referenced only inside the sync job', () => {
      const where = (name: string) => ({
        top: refsIn(topLevel()).includes(name),
        sync: refsIn(jobsOf()[JOB]).includes(name),
        check: refsIn(jobsOf()[CHECK_JOB]).includes(name),
      });
      expect({
        openai: where(SECRET_NAME),
        langsmith: where(LANGSMITH_SECRET_NAME),
      }).toEqual({
        openai: { top: false, sync: true, check: false },
        langsmith: { top: false, sync: true, check: false },
      });
    });

    it('CLAUDE_CODE_OAUTH_TOKEN is passed only by the check job, through its secrets block', () => {
      const check = jobsOf()[CHECK_JOB] ?? {};
      expect({
        top: refsIn(topLevel()).includes(CHECK_SECRET_NAME),
        sync: refsIn(jobsOf()[JOB]).includes(CHECK_SECRET_NAME),
        checkSecrets: check.secrets,
        checkRefs: refsIn(check),
        bodyOccurrences: countIn(bodyText(), /secrets\.CLAUDE_CODE_OAUTH_TOKEN/),
      }).toEqual({
        top: false,
        sync: false,
        checkSecrets: { [CHECK_SECRET_NAME]: CHECK_SECRET_EXPR },
        checkRefs: [CHECK_SECRET_NAME],
        bodyOccurrences: 1,
      });
    });

    it('each job reads only its own allowed secrets, and nothing reads them in bulk', () => {
      const checkAllowed = [CHECK_SECRET_NAME];
      expect({
        syncDisallowed: refsIn(jobsOf()[JOB]).filter((n) => !ALLOWED_SECRETS.includes(n)),
        checkDisallowed: refsIn(jobsOf()[CHECK_JOB]).filter((n) => !checkAllowed.includes(n)),
        bulkAccess: ['secrets[', 'toJSON(secrets)', 'secrets: inherit'].filter((p) => bodyText().includes(p)),
      }).toEqual({ syncDisallowed: [], checkDisallowed: [], bulkAccess: [] });
    });

    it('check job token permissions are exactly contents write and pull-requests write (it pushes the corrected notes)', () => {
      expect(jobsOf()[CHECK_JOB]?.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
    });

    it('check job calls the reusable articles check, only after sync, and only when sync opened a PR', () => {
      const check = jobsOf()[CHECK_JOB] ?? {};
      expect({
        uses: check.uses,
        needs: check.needs,
        ifAlwaysAndPr: (check.if ?? '').includes('always()') && /needs\.sync\.outputs\.pr\s*!=\s*''/.test(check.if ?? ''),
        withPr: check.with?.pr,
      }).toEqual({
        uses: CHECK_WORKFLOW,
        needs: JOB,
        ifAlwaysAndPr: true,
        withPr: '${{ needs.sync.outputs.pr }}',
      });
    });

    it('check job passes the practice slug (pretend_new) to the checker as slugs', () => {
      expect(jobsOf()[CHECK_JOB]?.with?.slugs).toBe('${{ inputs.pretend_new }}');
    });

    it('sync job exposes the PR number from the Open the PR step', () => {
      const openPr = stepById('pr');
      expect({
        pr: syncJob().outputs?.pr,
        opensPr: runOf(openPr).includes('gh pr create'),
        writesNumber: /echo "number=.*>> "?\$GITHUB_OUTPUT"?/.test(runOf(openPr)) || runOf(openPr).includes('number='),
      }).toEqual({
        pr: '${{ steps.pr.outputs.number }}',
        opensPr: true,
        writesNumber: true,
      });
    });
  });

  it('(3) gate step is skipped on practice runs and checks for an open articles/sync PR', () => {
    const gate = stepById('gate');
    expect({
      ifMentionsPretend: ifOf(gate).includes('PRETEND'),
      runMentionsBranch: runOf(gate).includes('articles/sync'),
    }).toEqual({ ifMentionsPretend: true, runMentionsBranch: true });
  });

  it('(4) a failure step tells the articles-sync label that nothing was added', () => {
    const failure = steps().find((s) => ifOf(s).includes('failure()') && runOf(s).includes('articles-sync'));
    expect({
      found: failure !== undefined,
      saysNothingAdded: /nothing (was )?added/i.test(runOf(failure ?? {})),
    }).toEqual({ found: true, saysNothingAdded: true });
  });

  it('(5) the articles-budget issue step runs on budget_exhausted and never on failure()', () => {
    const budget = findStep(
      (s) => runOf(s).includes('articles-budget') && runOf(s).includes('gh issue create'),
      'articles-budget issue creation',
    );
    expect({
      found: true,
      ifMentionsBudget: ifOf(budget).includes("steps.status.outputs.status == 'budget_exhausted'"),
      ifHasFailure: ifOf(budget).includes('failure()'),
    }).toEqual({ found: true, ifMentionsBudget: true, ifHasFailure: false });
  });

  it('(5) a step closes open articles-budget issues on success and never on failure()', () => {
    const closer = findStep(
      (s) => runOf(s).includes('articles-budget') && runOf(s).includes('gh issue close'),
      'articles-budget issue closing',
    );
    expect({
      found: true,
      ifMentionsSuccess: ifOf(closer).includes('added') && ifOf(closer).includes('nothing_new'),
      ifHasFailure: ifOf(closer).includes('failure()'),
    }).toEqual({ found: true, ifMentionsSuccess: true, ifHasFailure: false });
  });

  it('(5) the failure-report step files or comments on the articles-sync issue and never closes one', () => {
    const filer = steps().find((s) => ifOf(s).includes('failure()') && runOf(s).includes('articles-sync'));
    expect({
      found: filer !== undefined,
      createsOrComments: /gh issue (create|comment)\b/.test(runOf(filer ?? {})),
      closes: runOf(filer ?? {}).includes('gh issue close'),
    }).toEqual({ found: true, createsOrComments: true, closes: false });
  });

  it('(5) a step closes open articles-sync issues on success, not on failure()', () => {
    const closer = steps().find((s) => runOf(s).includes('gh issue close') && runOf(s).includes('articles-sync'));
    expect({
      found: closer !== undefined,
      listsOpenLabelled: runOf(closer ?? {}).includes('gh issue list --label articles-sync --state open'),
      ifMentionsAddedAndNothingNew: ifOf(closer ?? {}).includes('added') && ifOf(closer ?? {}).includes('nothing_new'),
      ifHasFailure: ifOf(closer ?? {}).includes('failure()'),
    }).toEqual({ found: true, listsOpenLabelled: true, ifMentionsAddedAndNothingNew: true, ifHasFailure: false });
  });

  it('(5) the articles-sync closer runs only after the PR is opened, so a later failure keeps the issue open', () => {
    const indexOf = (pred: (s: Step) => boolean) => allSteps().findIndex(pred);
    const closerIdx = indexOf((s) => runOf(s).includes('gh issue close') && runOf(s).includes('articles-sync'));
    const prIdx = indexOf((s) => runOf(s).includes('gh pr create'));
    const pushIdx = indexOf((s) => runOf(s).includes('git push'));
    const checksIdx = indexOf((s) => s.id === 'checks');
    expect({
      closerFound: closerIdx !== -1,
      afterPrCreate: closerIdx > prIdx,
      afterPush: closerIdx > pushIdx,
      afterChecks: closerIdx > checksIdx,
    }).toEqual({ closerFound: true, afterPrCreate: true, afterPush: true, afterChecks: true });
  });

  it('(5) the articles-budget closer still runs before the checks step', () => {
    const budgetCloserIdx = allSteps().findIndex(
      (s) => runOf(s).includes('gh issue close') && runOf(s).includes('articles-budget'),
    );
    const checksIdx = allSteps().findIndex((s) => s.id === 'checks');
    expect({
      found: budgetCloserIdx !== -1,
      beforeChecks: budgetCloserIdx !== -1 && budgetCloserIdx < checksIdx,
    }).toEqual({ found: true, beforeChecks: true });
  });

  it('(5) the articles-sync closer has no explicit status function, so the implicit success() applies', () => {
    const closer = steps().find((s) => runOf(s).includes('gh issue close') && runOf(s).includes('articles-sync'));
    const explicitStatus = /always\(\)|failure\(\)|cancelled\(\)|success\(\)/.test(ifOf(closer ?? {}));
    expect({ found: closer !== undefined, explicitStatus }).toEqual({ found: true, explicitStatus: false });
  });

  it('(5) the articles-sync closer comment starts "The sync ran fine again:" and links the run', () => {
    const closer = steps().find((s) => runOf(s).includes('gh issue close') && runOf(s).includes('articles-sync'));
    const run = runOf(closer ?? {});
    const env = closer?.env ?? {};
    expect({
      commentStartsFine: /--comment\s+["']The sync ran fine again:/.test(run),
      referencesRunUrl: run.includes('RUN_URL') || String(env.RUN_URL ?? '').length > 0,
    }).toEqual({ commentStartsFine: true, referencesRunUrl: true });
  });

  it('(6) no step pushes to main', () => {
    const offending = allSteps()
      .map(runOf)
      .flatMap((r) => FORBIDDEN_PUSHES.filter((p) => r.includes(p)));
    expect({ offending }).toEqual({ offending: [] });
  });

  it('(6) the commit step writes only to articles/sync and articles/practice- branches', () => {
    const commit = findStep((s) => runOf(s).includes('git commit'), 'commit step');
    expect({
      missing: misses(runOf(commit), ['articles/sync', 'articles/practice-']),
    }).toEqual({ missing: [] });
  });

  it('(6) a PR step opens the PR with gh pr create', () => {
    expect(allSteps().some((s) => runOf(s).includes('gh pr create'))).toBe(true);
  });

  it('(7) checks step is non-blocking and runs npm test and npm run build', () => {
    const checks = stepById('checks');
    expect({
      continueOnError: checks['continue-on-error'],
      missing: misses(runOf(checks), ['npm test', 'npm run build']),
    }).toEqual({ continueOnError: true, missing: [] });
  });

  it('(8) sync step runs npm run articles:sync', () => {
    expect(runOf(stepById('sync'))).toContain('npm run articles:sync');
  });

  it('status step exists', () => {
    expect(stepById('status')).toBeDefined();
  });

  it('a final failure step exists and is labelled articles-sync', () => {
    expect(steps().some((s) => ifOf(s).includes('failure()') && runOf(s).includes('articles-sync'))).toBe(true);
  });

  describe('run-name and the source input', () => {
    const TITLES = {
      schedule: 'Articles sync · GitHub timer',
      vercel: 'Articles sync · Vercel schedule',
      practice: 'Articles sync · practice run',
      plain: 'Articles sync',
    };

    function runName(): string {
      return String(wf['run-name'] ?? '');
    }

    function dispatchInputs(): Record<string, unknown> {
      const dispatch = triggers(wf).workflow_dispatch as { inputs?: Record<string, unknown> } | undefined;
      return dispatch?.inputs ?? {};
    }

    it('run-name titles each run by its starter: GitHub timer, Vercel schedule, practice run, or plain', () => {
      expect({
        hasRunName: runName().length > 0,
        // The plain title is checked with its quotes: it is a substring of the other three.
        missing: misses(runName(), [TITLES.schedule, TITLES.vercel, TITLES.practice, `'${TITLES.plain}'`]),
      }).toEqual({ hasRunName: true, missing: [] });
    });

    it('run-name checks for the schedule event first', () => {
      expect(runName()).toContain("github.event_name == 'schedule'");
    });

    it('run-name compares inputs.source with exactly DISPATCH_SOURCE, the value the trigger sends', () => {
      const compared = [...runName().matchAll(/inputs\.source\s*==\s*'([^']*)'/g)].map((m) => m[1]);
      expect({
        declared: 'source' in dispatchInputs(),
        compared,
      }).toEqual({ declared: true, compared: [DISPATCH_SOURCE] });
    });

    it('every key the trigger sends in the dispatch body is a declared workflow input', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      let body: { inputs?: Record<string, unknown> } = {};
      const fetchImpl = jest.fn(async (_url: unknown, init?: unknown) => {
        body = JSON.parse((init as RequestInit).body as string);
        return new Response(null, { status: 204 });
      });
      try {
        await triggerArticlesSync({ token: 'fake-token-for-shape-check', fetchImpl });
      } finally {
        logSpy.mockRestore();
      }
      const declared = Object.keys(dispatchInputs());
      expect({
        undeclared: Object.keys(body.inputs ?? {}).filter((k) => !declared.includes(k)),
        sentSource: body.inputs?.source,
      }).toEqual({ undeclared: [], sentSource: DISPATCH_SOURCE });
    });

    it('the source input is used only for the run-name title, never in a step or the job env', () => {
      const hits = JSON.stringify(syncJob()).match(/inputs\.source\b/g) ?? [];
      expect({ occurrences: hits.length }).toEqual({ occurrences: 0 });
    });
  });
});
