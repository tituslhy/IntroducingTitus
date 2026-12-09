/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync, type SpawnSyncReturns } from 'child_process';

// Behaviour tests for the articles check helpers and the shared Claude usage reader:
//   .github/shared/claude-usage.sh      (also used by the issue agent)
//   .github/articles-check/prepare.sh   (writes .articles-check/<slug>/ for the checker)
//   .github/articles-check/report.sh    (turns the checker's output into a PR comment)
//   .github/articles-check/apply.mjs    (writes the checker's verified corrections into the content files)
// Each script runs under bash with fake `gh` / `git` binaries first on PATH, which log their argv to CALLS_LOG.

type Result = SpawnSyncReturns<string>;
type Env = Record<string, string>;

// 1796688000 is Tue 08 Dec 2026 00:00 UTC, which is 08:00 in Singapore (UTC+8).
const RESETS_AT_S = 1796688000;
const RESETS_AT_SGT = 'Tue 08 Dec 08:00 SGT';

const GH_FAKE = `#!/usr/bin/env bash
printf 'gh %s\\n' "$*" >> "$CALLS_LOG"
exit 0
`;

const GIT_FAKE = `#!/usr/bin/env bash
printf 'git %s\\n' "$*" >> "$CALLS_LOG"
if [ "$1" = "diff" ]; then cat "\${FAKE_GIT_DIFF:-/dev/null}"; fi
exit 0
`;

const madeDirs: string[] = [];

function repoPath(...parts: string[]): string {
  return path.join(process.cwd(), ...parts);
}

function makeSandbox(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-'));
  madeDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'gh'), GH_FAKE, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin', 'git'), GIT_FAKE, { mode: 0o755 });
  return dir;
}

function callsLog(dir: string): string[] {
  const file = path.join(dir, 'calls.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0);
}

function runBash(script: string, args: string[], cwd: string, vars: Env = {}): Result {
  return spawnSync('bash', [script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 20000,
    // Deliberately not spreading process.env: only what each test sets reaches the script.
    env: {
      PATH: `${cwd}/bin:${process.env.PATH ?? ''}`,
      CALLS_LOG: path.join(cwd, 'calls.log'),
      TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
      NODE_ENV: 'test',
      ...vars,
    },
  });
}

function writeFixture(dir: string, name: string, content: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

// ---------------------------------------------------------------------------
// claude-usage.sh
// ---------------------------------------------------------------------------

type UsageOut = { state: string; detail: string; lines: string[] };

function usage(exec: string | undefined, fixture?: string): UsageOut {
  const dir = makeSandbox();
  const file = fixture === undefined ? undefined : writeFixture(dir, 'exec.json', fixture);
  const arg = exec ?? file ?? '';
  const result = runBash(repoPath('.github/shared/claude-usage.sh'), arg ? [arg] : [], dir);
  if (result.status !== 0) throw new Error(`claude-usage.sh exited ${result.status}: ${result.stderr}`);
  const lines = result.stdout.split('\n').filter((l) => l.length > 0);
  const state = lines.find((l) => l.startsWith('state='))?.slice('state='.length) ?? '';
  const detail = lines.find((l) => l.startsWith('detail='))?.slice('detail='.length) ?? '';
  return { state, detail, lines };
}

describe('claude-usage.sh', () => {
  afterEach(() => {
    for (const dir of madeDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('warns with the percentage used and the reset time in SGT for an allowed_warning event', () => {
    const exec = JSON.stringify([
      { type: 'system' },
      {
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed_warning',
          rate_limit_type: 'five_hour',
          utilization: 0.87,
          resets_at: RESETS_AT_S,
        },
      },
    ]);
    expect(usage(undefined, exec)).toEqual({
      state: 'warning',
      detail: `Claude usage is close to the 5-hour session limit (87% used), resets ${RESETS_AT_SGT}.`,
      lines: [
        'state=warning',
        `detail=Claude usage is close to the 5-hour session limit (87% used), resets ${RESETS_AT_SGT}.`,
      ],
    });
  });

  it('reads reset times given in milliseconds the same as seconds', () => {
    const seconds = usage(undefined, JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed_warning', rate_limit_type: 'seven_day', utilization: 0.5, resets_at: RESETS_AT_S },
    }));
    const millis = usage(undefined, JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed_warning', rate_limit_type: 'seven_day', utilization: 0.5, resets_at: RESETS_AT_S * 1000 },
    }));
    expect(millis.detail).toBe(seconds.detail);
    expect(millis.detail).toContain(`resets ${RESETS_AT_SGT}`);
  });

  it('reports a rejected rate_limit_event as a limit, with the reset in SGT from milliseconds', () => {
    const exec = JSON.stringify([
      {
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'rejected',
          rate_limit_type: 'seven_day',
          resets_at: RESETS_AT_S * 1000,
        },
      },
    ]);
    expect(usage(undefined, exec)).toEqual({
      state: 'limit',
      detail: `Claude usage limit reached (weekly limit, resets ${RESETS_AT_SGT}).`,
      lines: ['state=limit', `detail=Claude usage limit reached (weekly limit, resets ${RESETS_AT_SGT}).`],
    });
  });

  it('a rejected event beats a warning that came before it', () => {
    const exec = JSON.stringify([
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rate_limit_type: 'five_hour', utilization: 0.9 } },
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rate_limit_type: 'five_hour' } },
    ]);
    const out = usage(undefined, exec);
    expect({ state: out.state, detail: out.detail }).toEqual({
      state: 'limit',
      detail: 'Claude usage limit reached (5-hour session limit).',
    });
  });

  it('a rejected event that the run got past is a warning, not a limit, with the reset in SGT', () => {
    const out = usage(undefined, REJECTED_THEN_OK);
    expect({ state: out.state, startsRight: out.detail.startsWith('Claude usage hit the') }).toEqual({
      state: 'warning',
      startsRight: true,
    });
    expect(out.detail).toBe(
      `Claude usage hit the 5-hour session limit during the run, which still finished; it resets ${RESETS_AT_SGT}.`,
    );
  });

  it('a rejected event followed by an error result is a limit', () => {
    const exec = JSON.stringify([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rate_limit_type: 'five_hour', resets_at: RESETS_AT_S } },
      { type: 'result', is_error: true, result: 'Something broke' },
    ]);
    expect(usage(undefined, exec)).toMatchObject({
      state: 'limit',
      detail: `Claude usage limit reached (5-hour session limit, resets ${RESETS_AT_SGT}).`,
    });
  });

  it('a rejected event with no result at all is a limit', () => {
    const exec = JSON.stringify([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rate_limit_type: 'five_hour', resets_at: RESETS_AT_S } },
    ]);
    expect(usage(undefined, exec).state).toBe('limit');
  });

  it('reads a 429 error result as a limit, quoting the result text', () => {
    const exec = JSON.stringify([
      { type: 'result', is_error: true, api_error_status: 429, result: 'API Error: 429 slow down' },
    ]);
    expect(usage(undefined, exec)).toMatchObject({
      state: 'limit',
      detail: 'Claude usage limit reached: API Error: 429 slow down',
    });
  });

  it.each([
    "You've hit your limit · resets 5pm",
    "You've hit your weekly limit",
    'Claude AI usage limit reached|1796688000',
  ])('reads an error result whose text says it is a usage limit as a limit: %s', (text) => {
    const exec = JSON.stringify([{ type: 'result', is_error: true, result: text }]);
    expect(usage(undefined, exec).state).toBe('limit');
  });

  it.each([
    'Reached max turns limit',
    'Error: context limit reached',
    'Turn limit reached before the check finished',
    'Error: rate limit exceeded',
    'rate limit',
  ])('an error result that is not a usage limit (no 429) is ok, not a limit: %s', (text) => {
    const exec = JSON.stringify([{ type: 'result', is_error: true, result: text }]);
    expect(usage(undefined, exec)).toMatchObject({ state: 'ok', detail: '' });
  });

  it('a rate-limit style error with HTTP 429 is still a limit (the status, not the text, decides)', () => {
    const exec = JSON.stringify([
      { type: 'result', is_error: true, api_error_status: 429, result: 'Error: context limit reached' },
    ]);
    expect(usage(undefined, exec).state).toBe('limit');
  });

  it('a single object (not an array) is read the same way', () => {
    const exec = JSON.stringify({ type: 'result', is_error: true, api_error_status: 429, result: 'Too many requests' });
    expect(usage(undefined, exec).state).toBe('limit');
  });

  it('a successful run with no events is ok, with an empty detail', () => {
    const exec = JSON.stringify([
      { type: 'system' },
      { type: 'result', is_error: false, result: 'Done.' },
    ]);
    expect(usage(undefined, exec)).toEqual({
      state: 'ok',
      detail: '',
      lines: ['state=ok', 'detail='],
    });
  });

  it('an error that does not read like a usage limit is not a limit (and is not a warning)', () => {
    const exec = JSON.stringify([{ type: 'result', is_error: true, api_error_status: 500, result: 'Something broke' }]);
    expect(usage(undefined, exec)).toMatchObject({ state: 'ok', detail: '' });
  });

  it('a result that mentions "rate limit" but is not an error is not a limit', () => {
    const exec = JSON.stringify([{ type: 'result', is_error: false, result: 'Explained the rate limit in the docs.' }]);
    expect(usage(undefined, exec)).toMatchObject({ state: 'ok', detail: '' });
  });

  it('keeps the detail to one line even when the result text has newlines', () => {
    const exec = JSON.stringify([
      { type: 'result', is_error: true, result: 'usage limit reached\nsecond line\r\nthird' },
    ]);
    const out = usage(undefined, exec);
    expect(out.state).toBe('limit');
    expect(out.lines).toHaveLength(2);
    expect(out.detail).toBe('Claude usage limit reached: usage limit reached second line  third');
  });

  it('an unparseable file is unknown, one line, never a failure', () => {
    const out = usage(undefined, '{ this is not json');
    expect(out).toEqual({ state: 'unknown', detail: '', lines: ['state=unknown', 'detail='] });
  });

  it('an empty file is unknown', () => {
    expect(usage(undefined, '').state).toBe('unknown');
  });

  it('a missing file is unknown', () => {
    const dir = makeSandbox();
    const result = runBash(repoPath('.github/shared/claude-usage.sh'), [path.join(dir, 'nope.json')], dir);
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: 'state=unknown\ndetail=\n',
    });
  });

  it('no argument at all is unknown', () => {
    const dir = makeSandbox();
    const result = runBash(repoPath('.github/shared/claude-usage.sh'), [], dir);
    expect(result.stdout).toBe('state=unknown\ndetail=\n');
  });
});

// ---------------------------------------------------------------------------
// prepare.sh
// ---------------------------------------------------------------------------

const ARTICLES = [
  { slug: 'alpha-post', title: 'Alpha Post', body: 'Alpha body text' },
  { slug: 'beta-post', title: 'Beta Post', body: 'Beta line one\n\nBeta line two' },
  { slug: 'delta-post', title: 'Delta Post', body: 'Only in the articles file' },
];
const NOTES = {
  'alpha-post': {
    summary: 'Alpha summary',
    keywords: ['alpha', 'agents'],
    sections: { intro: 'Intro note' },
    reviewed: true,
  },
  'beta-post': {
    summary: 'Beta summary',
    keywords: ['beta'],
    sections: { intro: 'Beta intro', end: 'Beta end' },
    reviewed: false,
  },
};

function contentSandbox(): string {
  const dir = makeSandbox();
  fs.mkdirSync(path.join(dir, 'content', 'feed-posts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'content', 'articles.json'), JSON.stringify(ARTICLES));
  // delta-post is deliberately missing from the notes.
  const { 'alpha-post': alpha, 'beta-post': beta } = NOTES;
  fs.writeFileSync(path.join(dir, 'content', 'article-notes.json'), JSON.stringify({ 'alpha-post': alpha, 'beta-post': beta }));
  return dir;
}

function prepare(dir: string, vars: Env = {}): Result {
  return runBash(repoPath('.github/articles-check/prepare.sh'), [], dir, vars);
}

function slugDirs(dir: string): string[] {
  const root = path.join(dir, '.articles-check');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).sort();
}

describe('prepare.sh', () => {
  afterEach(() => {
    for (const dir of madeDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('with SLUGS, writes article.md and notes.json for each slug and prints slugs=', () => {
    const dir = contentSandbox();
    const result = prepare(dir, { SLUGS: 'alpha-post,beta-post' });
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: 'slugs=alpha-post,beta-post\n',
    });
    expect(fs.readFileSync(path.join(dir, '.articles-check/alpha-post/article.md'), 'utf8')).toBe(
      '# Alpha Post\n\nAlpha body text\n',
    );
    expect(fs.readFileSync(path.join(dir, '.articles-check/beta-post/article.md'), 'utf8')).toBe(
      '# Beta Post\n\nBeta line one\n\nBeta line two\n',
    );
  });

  it('notes.json holds only summary, keywords and sections', () => {
    const dir = contentSandbox();
    prepare(dir, { SLUGS: 'alpha-post' });
    const notes = JSON.parse(fs.readFileSync(path.join(dir, '.articles-check/alpha-post/notes.json'), 'utf8'));
    expect(notes).toEqual({
      summary: 'Alpha summary',
      keywords: ['alpha', 'agents'],
      sections: { intro: 'Intro note' },
    });
  });

  it('tolerates spaces around the comma-separated slugs', () => {
    const dir = contentSandbox();
    const result = prepare(dir, { SLUGS: ' alpha-post , beta-post ' });
    expect(result.stdout).toBe('slugs=alpha-post,beta-post\n');
  });

  it('skips slugs that are not slugs (path tricks, uppercase, leading dash) and creates nothing outside the folder', () => {
    const dir = contentSandbox();
    const result = prepare(dir, { SLUGS: '../evil,UPPER,-x,alpha-post' });
    expect({
      stdout: result.stdout,
      skippedNotes: (result.stderr.match(/skipping a slug that isn't one/g) ?? []).length,
      dirs: slugDirs(dir),
      evilOutside: fs.existsSync(path.join(dir, 'evil')),
    }).toEqual({
      stdout: 'slugs=alpha-post\n',
      skippedNotes: 3,
      dirs: ['alpha-post'],
      evilOutside: false,
    });
  });

  it('skips a slug that is in neither content file', () => {
    const dir = contentSandbox();
    const result = prepare(dir, { SLUGS: 'gamma-post' });
    expect({ stdout: result.stdout, dirs: slugDirs(dir), stderrNamesIt: result.stderr.includes('gamma-post') }).toEqual({
      stdout: 'slugs=\n',
      dirs: [],
      stderrNamesIt: true,
    });
  });

  it('skips a slug that is in the articles file but has no notes', () => {
    const dir = contentSandbox();
    const result = prepare(dir, { SLUGS: 'delta-post,alpha-post' });
    expect({ stdout: result.stdout, dirs: slugDirs(dir) }).toEqual({
      stdout: 'slugs=alpha-post\n',
      dirs: ['alpha-post'],
    });
  });

  it('wipes a stale .articles-check folder before writing', () => {
    const dir = contentSandbox();
    fs.mkdirSync(path.join(dir, '.articles-check/stale-post'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.articles-check/stale-post/article.md'), 'old');
    prepare(dir, { SLUGS: 'alpha-post' });
    expect(slugDirs(dir)).toEqual(['alpha-post']);
  });

  it('with no SLUGS, takes the feed posts this branch adds compared with origin/main', () => {
    const dir = contentSandbox();
    const diff = writeFixture(
      dir,
      'diff.txt',
      'content/feed-posts/alpha-post.json\ncontent/feed-posts/README.md\ncontent/feed-posts/beta-post.json\n',
    );
    const result = prepare(dir, { FAKE_GIT_DIFF: diff });
    expect({
      stdout: result.stdout,
      gitCalls: callsLog(dir).filter((l) => l.startsWith('git ')),
    }).toEqual({
      stdout: 'slugs=alpha-post,beta-post\n',
      gitCalls: ['git diff --name-only --diff-filter=A origin/main...HEAD -- content/feed-posts/'],
    });
  });

  it('with an empty SLUGS, falls back to the diff', () => {
    const dir = contentSandbox();
    const diff = writeFixture(dir, 'diff.txt', 'content/feed-posts/beta-post.json\n');
    expect(prepare(dir, { SLUGS: '', FAKE_GIT_DIFF: diff }).stdout).toBe('slugs=beta-post\n');
  });

  it('prints slugs= (empty) when nothing is added and no SLUGS are given', () => {
    const dir = contentSandbox();
    const diff = writeFixture(dir, 'diff.txt', '');
    const result = prepare(dir, { FAKE_GIT_DIFF: diff });
    expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 0, stdout: 'slugs=\n' });
    expect(slugDirs(dir)).toEqual([]);
  });

  it('prints slugs= (empty) when every SLUGS entry is rejected', () => {
    const dir = contentSandbox();
    expect(prepare(dir, { SLUGS: '../x,Bad' }).stdout).toBe('slugs=\n');
  });
});

// ---------------------------------------------------------------------------
// report.sh
// ---------------------------------------------------------------------------

const OK_USAGE = JSON.stringify([{ type: 'result', is_error: false, result: 'done' }]);
const LIMIT_USAGE = JSON.stringify([
  { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rate_limit_type: 'five_hour', resets_at: RESETS_AT_S } },
]);
const WARNING_USAGE = JSON.stringify([
  {
    type: 'rate_limit_event',
    rate_limit_info: { status: 'allowed_warning', rate_limit_type: 'five_hour', utilization: 0.9, resets_at: RESETS_AT_S },
  },
]);
const REJECTED_THEN_OK = JSON.stringify([
  { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rate_limit_type: 'five_hour', resets_at: RESETS_AT_S } },
  { type: 'result', is_error: false, result: 'done' },
]);
const FINDING = {
  where: 'Alpha summary',
  note_says: 'Launched in 2020',
  article_says: 'Launched in 2021',
  problem: 'The year is wrong.',
};
const STRUCTURED_WITH_FINDING = JSON.stringify({
  articles: [{ slug: 'alpha-post', notes_checked: 3, findings: [FINDING] }],
});
const STRUCTURED_CLEAR = JSON.stringify({
  articles: [{ slug: 'alpha-post', notes_checked: 3, findings: [] }],
});

type ReportOpts = {
  structured?: string;
  exec?: string;
  pr?: string;
  slugs?: string;
  model?: string;
  applied?: string; // what apply.mjs wrote to APPLIED (omitted: no file)
  pushResult?: string;
};

function report(opts: ReportOpts): { result: Result; dir: string; summary: string; body: string; ghArgs: string[] } {
  const dir = makeSandbox();
  const execFile = writeFixture(dir, 'exec.json', opts.exec ?? '');
  const runnerTemp = path.join(dir, 'runner');
  fs.mkdirSync(runnerTemp);
  const summaryFile = path.join(dir, 'summary.md');
  fs.writeFileSync(summaryFile, '');
  const appliedFile = path.join(dir, 'applied.json');
  if (opts.applied !== undefined) fs.writeFileSync(appliedFile, opts.applied);
  const result = runBash(repoPath('.github/articles-check/report.sh'), [], dir, {
    APPLIED: appliedFile,
    PUSH_RESULT: opts.pushResult ?? '',
    STRUCTURED: opts.structured ?? '',
    EXEC: execFile,
    PR: opts.pr ?? '',
    SLUGS: opts.slugs ?? 'alpha-post',
    MODEL: opts.model ?? 'Claude Sonnet 5.5',
    RUN_URL: 'https://example.test/run/1',
    RUNNER_TEMP: runnerTemp,
    GITHUB_STEP_SUMMARY: summaryFile,
  });
  const bodyFile = path.join(runnerTemp, 'articles-check-comment.md');
  return {
    result,
    dir,
    summary: fs.readFileSync(summaryFile, 'utf8'),
    body: fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile, 'utf8') : '',
    ghArgs: callsLog(dir).filter((l) => l.startsWith('gh ')),
  };
}

describe('report.sh', () => {
  afterEach(() => {
    for (const dir of madeDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists findings and exits 0 when the checker found problems', () => {
    const r = report({ structured: STRUCTURED_WITH_FINDING, exec: OK_USAGE });
    expect({ status: r.result.status, stderr: r.result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(r.body).toContain('**alpha-post**: checked 3 notes, 1 to look at:');
    expect(r.body).toContain('- **Alpha summary**: the note says "Launched in 2020".');
    expect(r.body).toContain('The article: "Launched in 2021".');
    expect(r.body).toContain('The year is wrong.');
    expect(r.body).toContain('Run: https://example.test/run/1');
    expect(r.summary).toContain('to look at');
  });

  it.each([
    [1, 'checked 1 note, '],
    [2, 'checked 2 notes, '],
  ])('says "note" for notes_checked %i and "notes" otherwise: "%s"', (count, phrase) => {
    const structured = JSON.stringify({ articles: [{ slug: 'alpha-post', notes_checked: count, findings: [] }] });
    const r = report({ structured, exec: OK_USAGE });
    expect({ status: r.result.status, line: r.body.includes(`**alpha-post**: ${phrase}everything matches the article.`) }).toEqual({
      status: 0,
      line: true,
    });
    expect(r.body).not.toContain(count === 1 ? 'checked 1 notes' : 'checked 2 note,');
  });

  it('says everything matches and exits 0 when there are no findings', () => {
    const r = report({ structured: STRUCTURED_CLEAR, exec: OK_USAGE });
    expect({ status: r.result.status, clear: r.body.includes('everything matches the article.') }).toEqual({
      status: 0,
      clear: true,
    });
    expect(r.body).not.toContain('to look at');
  });

  it.each([
    ['a rejected event the run got past', REJECTED_THEN_OK],
    ['a rejected event and no result', LIMIT_USAGE],
  ])('a valid answer with %s is still reported: findings shown, no "Checker skipped", exit 0', (_label, exec) => {
    const r = report({ structured: STRUCTURED_WITH_FINDING, exec });
    expect({
      status: r.result.status,
      findings: r.body.includes('1 to look at:'),
      skipped: r.body.includes('Checker skipped'),
      notChecked: r.body.includes('Not checked'),
    }).toEqual({ status: 0, findings: true, skipped: false, notChecked: false });
  });

  it('says the check was skipped and exits 1 on a usage limit with no structured output', () => {
    const r = report({ structured: '', exec: LIMIT_USAGE });
    expect({
      status: r.result.status,
      skipped: r.body.includes('Checker skipped: Claude usage limit reached (5-hour session limit, resets Tue 08 Dec 08:00 SGT).'),
    }).toEqual({ status: 1, skipped: true });
    expect(r.body).not.toContain('everything matches');
    expect(r.body).toContain('Re-run failed jobs');
  });

  it('says the checker did not finish and exits 1 when there is no structured output', () => {
    const r = report({ structured: '', exec: OK_USAGE });
    expect({ status: r.result.status, unfinished: r.body.includes("The checker didn't finish") }).toEqual({
      status: 1,
      unfinished: true,
    });
  });

  it.each([
    ['not JSON', 'nope'],
    ['JSON without an articles array', '{"articles":"none"}'],
  ])('treats structured output that is %s as not finished', (_label, structured) => {
    const r = report({ structured, exec: OK_USAGE });
    expect({ status: r.result.status, unfinished: r.body.includes("didn't finish") }).toEqual({ status: 1, unfinished: true });
  });

  it('a usage limit wins over a missing structured output (skipped, not "didn\'t finish")', () => {
    const r = report({ structured: '', exec: LIMIT_USAGE });
    expect({ status: r.result.status, skipped: r.body.includes('Checker skipped:') }).toEqual({ status: 1, skipped: true });
  });

  it('appends the warning line (italic) and still exits 0 when usage is close to the limit', () => {
    const r = report({ structured: STRUCTURED_CLEAR, exec: WARNING_USAGE });
    expect({
      status: r.result.status,
      line: r.body.includes(`_Claude usage is close to the 5-hour session limit (90% used), resets ${RESETS_AT_SGT}._`),
    }).toEqual({ status: 0, line: true });
  });

  it('posts with gh pr comment <n> --body-file when PR is set, also on a failed check', () => {
    const ok = report({ structured: STRUCTURED_CLEAR, exec: OK_USAGE, pr: '42' });
    const limited = report({ structured: '', exec: LIMIT_USAGE, pr: '42' });
    expect({
      okStatus: ok.result.status,
      okGh: ok.ghArgs.map((a) => a.replace(/ --body-file .*$/, ' --body-file <file>')),
      limitedStatus: limited.result.status,
      limitedGh: limited.ghArgs.map((a) => a.replace(/ --body-file .*$/, ' --body-file <file>')),
    }).toEqual({
      okStatus: 0,
      okGh: ['gh pr comment 42 --body-file <file>'],
      limitedStatus: 1,
      limitedGh: ['gh pr comment 42 --body-file <file>'],
    });
  });

  it('does not call gh when PR is empty (summary page only)', () => {
    const r = report({ structured: STRUCTURED_CLEAR, exec: OK_USAGE, pr: '' });
    expect({ status: r.result.status, ghArgs: r.ghArgs, summaryHasBody: r.summary.includes('everything matches') }).toEqual({
      status: 0,
      ghArgs: [],
      summaryHasBody: true,
    });
  });

  it('names a slug the answer leaves out ("Not checked: b") and exits 1', () => {
    const r = report({ structured: STRUCTURED_CLEAR, exec: OK_USAGE, slugs: 'alpha-post,b' });
    expect({ status: r.result.status, notChecked: r.body.includes('Not checked: b.') }).toEqual({
      status: 1,
      notChecked: true,
    });
    expect(r.summary).toContain('Not checked: b.');
  });

  it('an empty articles array leaves every slug unchecked: exits 1', () => {
    const r = report({ structured: '{"articles":[]}', exec: OK_USAGE });
    expect({ status: r.result.status, notChecked: r.body.includes('Not checked: alpha-post.') }).toEqual({
      status: 1,
      notChecked: true,
    });
  });

  it('treats findings: null as no findings: everything matches, exit 0', () => {
    const structured = JSON.stringify({ articles: [{ slug: 'alpha-post', notes_checked: 3, findings: null }] });
    const r = report({ structured, exec: OK_USAGE });
    expect({ status: r.result.status, clear: r.body.includes('everything matches the article.') }).toEqual({
      status: 0,
      clear: true,
    });
  });

  it('collapses a newline in model text to one line and defuses an @mention with a zero-width space', () => {
    const structured = JSON.stringify({
      articles: [
        {
          slug: 'alpha-post',
          notes_checked: 1,
          findings: [{ where: 'Alpha summary', note_says: 'first line\nsecond @titus', article_says: 'x', problem: 'y' }],
        },
      ],
    });
    const r = report({ structured, exec: OK_USAGE });
    const noteLine = r.body.split('\n').find((l) => l.includes('the note says')) ?? '';
    expect({
      status: r.result.status,
      noteLine,
      rawMention: /@(?!​)/.test(r.body),
    }).toEqual({
      status: 0,
      noteLine: '- **Alpha summary**: the note says "first line second @​titus".',
      rawMention: false,
    });
  });

  it.each(['42a', '12;rm', '-1', 'abc'])('a non-numeric PR (%s) exits 2 with no gh call and no comment', (pr) => {
    const r = report({ structured: STRUCTURED_CLEAR, exec: OK_USAGE, pr });
    expect({ status: r.result.status, ghArgs: r.ghArgs, body: r.body }).toEqual({ status: 2, ghArgs: [], body: '' });
    expect(r.result.stderr).toContain('PR must be a number');
  });
});

// ---------------------------------------------------------------------------
// report.sh: corrections the checker pushed (or could not push)
// ---------------------------------------------------------------------------

const FIX_FINDING = { ...FINDING, fix: 'Launched in 2021.' };
const STRUCTURED_WITH_FIX = JSON.stringify({
  articles: [{ slug: 'alpha-post', notes_checked: 3, findings: [FIX_FINDING] }],
});
const APPLIED_FIXED = JSON.stringify({
  'alpha-post': [{ status: 'fixed', before: 'Alpha launched in 2020.', after: 'Alpha launched in 2021.' }],
});
const APPLIED_SUGGESTED = (reason: string) => JSON.stringify({ 'alpha-post': [{ status: 'suggested', reason }] });

describe('report.sh with corrections', () => {
  afterEach(() => {
    for (const dir of madeDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('pushed: a fixed note shows what it was and what it is now, and the header says it was pushed', () => {
    const r = report({ structured: STRUCTURED_WITH_FIX, exec: OK_USAGE, applied: APPLIED_FIXED, pushResult: 'pushed' });
    expect({ status: r.result.status, stderr: r.result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(r.body).toContain('**alpha-post**: checked 3 notes, fixed 1 note (pushed to this branch; merging approves them):');
    expect(r.body).toContain('- **Alpha summary**: fixed.\n  Was: "Alpha launched in 2020."\n  Now: "Alpha launched in 2021."');
    expect(r.body).toContain('Why: The year is wrong. The article: "Launched in 2021".');
    expect(r.body).not.toContain('to look at');
    expect(r.body).not.toContain('Suggested:');
  });

  it('pushed with one fixed and one that could not be applied: both headers and both entries', () => {
    const structured = JSON.stringify({
      articles: [
        {
          slug: 'alpha-post',
          notes_checked: 3,
          findings: [FIX_FINDING, { ...FINDING, where: 'Other', note_says: 'Other 2020', fix: 'Other 2021.' }],
        },
      ],
    });
    const applied = JSON.stringify({
      'alpha-post': [
        { status: 'fixed', before: 'Alpha launched in 2020.', after: 'Alpha launched in 2021.' },
        { status: 'suggested', reason: "the words it quoted aren't in that note" },
      ],
    });
    const r = report({ structured, exec: OK_USAGE, applied, pushResult: 'pushed' });
    expect({
      status: r.result.status,
      header: r.body.includes('**alpha-post**: checked 3 notes, fixed 1 note (pushed to this branch), 1 to look at:'),
      open: r.body.includes(
        '- **Other**: the note says "Other 2020".\n  The article: "Launched in 2021".\n  The year is wrong.\n  Suggested: "Other 2021." (not applied: the words it quoted aren\'t in that note).',
      ),
    }).toEqual({ status: 0, header: true, open: true });
  });

  it.each([
    ['tests_failed', 'the article tests failed with it, so nothing was pushed'],
    ['push_failed', 'the push to this branch failed'],
    ['not_on_main', 'the checker never pushes to main'],
    ['', 'it could not be applied'],
  ])('push result "%s": the fix is a suggestion with the reason, never shown as fixed', (pushResult, reason) => {
    const r = report({ structured: STRUCTURED_WITH_FIX, exec: OK_USAGE, applied: APPLIED_FIXED, pushResult });
    expect({
      status: r.result.status,
      suggested: r.body.includes(`Suggested: "Launched in 2021." (not applied: ${reason}).`),
      headerOpen: r.body.includes('**alpha-post**: checked 3 notes, 1 to look at:'),
      shownAsFixed: r.body.includes('Was:') || r.body.includes('fixed 1 note'),
    }).toEqual({ status: 0, suggested: true, headerOpen: true, shownAsFixed: false });
  });

  it('a missing APPLIED file: every finding is a suggestion with the reason, even when the push succeeded', () => {
    const r = report({ structured: STRUCTURED_WITH_FIX, exec: OK_USAGE, pushResult: 'pushed' });
    expect({
      status: r.result.status,
      suggested: r.body.includes('Suggested: "Launched in 2021." (not applied: it could not be applied).'),
      shownAsFixed: r.body.includes('Was:'),
    }).toEqual({ status: 0, suggested: true, shownAsFixed: false });
  });

  it('a malformed APPLIED file is treated as missing, not as a crash', () => {
    const r = report({ structured: STRUCTURED_WITH_FIX, exec: OK_USAGE, applied: 'not json', pushResult: 'pushed' });
    expect({
      status: r.result.status,
      suggested: r.body.includes('(not applied: it could not be applied).'),
    }).toEqual({ status: 0, suggested: true });
  });

  it('a suggestion the checker wrote with an @mention is defused in the Suggested line', () => {
    const structured = JSON.stringify({
      articles: [{ slug: 'alpha-post', notes_checked: 3, findings: [{ ...FINDING, fix: 'Launched in 2021, per @titus.' }] }],
    });
    const r = report({ structured, exec: OK_USAGE, applied: APPLIED_SUGGESTED('the words it quoted aren\'t in that note'), pushResult: 'pushed' });
    const suggested = r.body.split('\n').find((l) => l.includes('Suggested:')) ?? '';
    expect({ status: r.result.status, suggested, rawMention: /@(?!​)/.test(r.body) }).toEqual({
      status: 0,
      suggested: '  Suggested: "Launched in 2021, per @​titus." (not applied: the words it quoted aren\'t in that note).',
      rawMention: false,
    });
  });

  it('an @mention in a corrected note is defused in the Now line too', () => {
    const structured = JSON.stringify({
      articles: [{ slug: 'alpha-post', notes_checked: 3, findings: [{ ...FINDING, fix: 'Launched in 2021 by @titus.' }] }],
    });
    const applied = JSON.stringify({
      'alpha-post': [{ status: 'fixed', before: 'Alpha launched in 2020.', after: 'Launched in 2021 by @titus.' }],
    });
    const r = report({ structured, exec: OK_USAGE, applied, pushResult: 'pushed' });
    expect({
      status: r.result.status,
      now: r.body.split('\n').find((l) => l.includes('Now:')) ?? '',
      rawMention: /@(?!​)/.test(r.body),
    }).toEqual({ status: 0, now: '  Now: "Launched in 2021 by @​titus."', rawMention: false });
  });
});

// ---------------------------------------------------------------------------
// apply.mjs: writes the checker's verified corrections into the content files
// ---------------------------------------------------------------------------

type ContentDoc = Record<string, unknown>;
type ApplyOpts = {
  notes?: unknown;
  articles?: unknown;
  rawNotes?: string;
  rawArticles?: string;
  structured?: string;
  slugs?: string;
};
type ApplyRun = {
  status: number | null;
  stdout: string;
  stderr: string;
  notesIn: string;
  articlesIn: string;
  notesOut: string;
  articlesOut: string;
  notes: Record<string, ContentDoc>;
  articles: Array<Record<string, unknown>>;
  results: Record<string, Array<Record<string, unknown>>> | undefined;
  outRaw: string | undefined;
};

const APPLY_SCRIPT = '.github/articles-check/apply.mjs';
const SLUG = 'alpha-post';
const jsonFile = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

const BASE_NOTES: Record<string, ContentDoc> = {
  'alpha-post': {
    summary: 'Alpha launched in 2020 for $5.',
    keywords: ['alpha'],
    reviewed: true,
    sections: { '(intro)': 'Contains only a divider.', Pricing: 'Costs $5 a month.', History: 'Founded in 2019.' },
  },
  'beta-post': {
    summary: 'Beta ships in March.',
    keywords: ['beta'],
    reviewed: true,
    sections: { Dates: 'Ships in March.' },
  },
};
const BASE_ARTICLES: Array<Record<string, unknown>> = [
  {
    slug: 'alpha-post',
    title: 'Alpha',
    summary: 'Alpha launched in 2020 for $5.',
    sectionNotes: { '(intro)': 'Contains only a divider.', Pricing: 'Costs $5 a month.', History: 'Founded in 2019.' },
  },
  { slug: 'beta-post', title: 'Beta', summary: 'Beta ships in March.', sectionNotes: { Dates: 'Ships in March.' } },
];

function finding(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    where: 'Pricing',
    note_says: 'Costs $5',
    article_says: 'costs $6 a month',
    problem: 'The price is wrong.',
    fix: 'Costs $6 a month.',
    ...over,
  };
}

function answer(findings: Array<Record<string, unknown>>, slug = SLUG): string {
  return JSON.stringify({ articles: [{ slug, notes_checked: 3, findings }] });
}

function applyRun(opts: ApplyOpts = {}): ApplyRun {
  const dir = makeSandbox();
  const content = path.join(dir, 'content');
  fs.mkdirSync(content);
  const notesIn = opts.rawNotes ?? jsonFile(opts.notes ?? BASE_NOTES);
  const articlesIn = opts.rawArticles ?? jsonFile(opts.articles ?? BASE_ARTICLES);
  fs.writeFileSync(path.join(content, 'article-notes.json'), notesIn);
  fs.writeFileSync(path.join(content, 'articles.json'), articlesIn);
  const out = path.join(dir, 'applied.json');
  const result = spawnSync(process.execPath, [repoPath(APPLY_SCRIPT)], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 20000,
    env: {
      CONTENT: content,
      OUT: out,
      SLUGS: opts.slugs ?? SLUG,
      STRUCTURED: opts.structured ?? '',
      TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
      NODE_ENV: 'test',
    },
  });
  const notesOut = fs.readFileSync(path.join(content, 'article-notes.json'), 'utf8');
  const articlesOut = fs.readFileSync(path.join(content, 'articles.json'), 'utf8');
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    notesIn,
    articlesIn,
    notesOut,
    articlesOut,
    notes: JSON.parse(notesOut),
    articles: JSON.parse(articlesOut),
    results: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : undefined,
    outRaw: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : undefined,
  };
}

/** How many lines differ between two files of the same length (-1 when the line count changed). */
function changedLines(before: string, after: string): number {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length !== b.length) return -1;
  return a.filter((line, i) => line !== b[i]).length;
}

function unchanged(run: ApplyRun): boolean {
  return run.notesOut === run.notesIn && run.articlesOut === run.articlesIn;
}

describe('apply.mjs', () => {
  afterEach(() => {
    for (const dir of madeDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fixes a summary in both files, one line changed in each, and reports it as fixed with before and after', () => {
    const run = applyRun({
      structured: answer([finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })]),
    });
    expect({
      status: run.status,
      stdout: run.stdout.trim(),
      notesSummary: run.notes[SLUG]?.summary,
      articlesSummary: run.articles[0]?.summary,
      diffs: [changedLines(run.notesIn, run.notesOut), changedLines(run.articlesIn, run.articlesOut)],
      results: run.results,
    }).toEqual({
      status: 0,
      stdout: 'applied=1',
      notesSummary: 'Alpha launched in 2021 for $5.',
      articlesSummary: 'Alpha launched in 2021 for $5.',
      diffs: [1, 1],
      results: {
        [SLUG]: [
          { status: 'fixed', before: 'Alpha launched in 2020 for $5.', after: 'Alpha launched in 2021 for $5.' },
        ],
      },
    });
  });

  it('fixes a section note in both files identically, leaves the other sections alone, and changes one line in each file', () => {
    const run = applyRun({ structured: answer([finding({ where: 'Pricing', note_says: 'Costs $5', fix: 'Costs $6 a month.' })]) });
    expect({
      status: run.status,
      notesPricing: run.notes[SLUG]?.sections && (run.notes[SLUG].sections as Record<string, string>).Pricing,
      articlesPricing: (run.articles[0]?.sectionNotes as Record<string, string>).Pricing,
      otherSections: (run.notes[SLUG]?.sections as Record<string, string>).History,
      diffs: [changedLines(run.notesIn, run.notesOut), changedLines(run.articlesIn, run.articlesOut)],
      applied: run.stdout.trim(),
    }).toEqual({
      status: 0,
      notesPricing: 'Costs $6 a month.',
      articlesPricing: 'Costs $6 a month.',
      otherSections: 'Founded in 2019.',
      diffs: [1, 1],
      applied: 'applied=1',
    });
  });

  it('trims the corrected note before writing it', () => {
    const run = applyRun({ structured: answer([finding({ fix: '   Costs $6 a month.  \n' })]) });
    expect({ status: run.status, stored: (run.notes[SLUG]?.sections as Record<string, string>).Pricing }).toEqual({
      status: 0,
      stored: 'Costs $6 a month.',
    });
  });

  it('applies corrections to two articles in one run and counts both', () => {
    const structured = JSON.stringify({
      articles: [
        { slug: 'alpha-post', notes_checked: 3, findings: [finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })] },
        { slug: 'beta-post', notes_checked: 1, findings: [finding({ where: 'Dates', note_says: 'Ships in March', fix: 'Ships in April.' })] },
      ],
    });
    const run = applyRun({ slugs: 'alpha-post,beta-post', structured });
    expect({
      stdout: run.stdout.trim(),
      beta: run.articles[1]?.sectionNotes,
      betaNotes: (run.notes['beta-post']?.sections as Record<string, string>).Dates,
    }).toEqual({
      stdout: 'applied=2',
      beta: { Dates: 'Ships in April.' },
      betaNotes: 'Ships in April.',
    });
  });

  it('counts only applied fixes: one fixed and one suggested gives applied=1 and only the fixed note is written', () => {
    const run = applyRun({
      structured: answer([
        finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' }),
        finding({ where: 'Pricing', note_says: 'Costs $9', fix: 'Costs $6 a month.' }),
      ]),
    });
    expect({
      stdout: run.stdout.trim(),
      results: run.results?.[SLUG]?.map((r) => r.status),
      notesChanged: run.notesOut !== run.notesIn,
    }).toEqual({ stdout: 'applied=1', results: ['fixed', 'suggested'], notesChanged: true });
  });

  it('a finding that is refused does not stop the others: one fix applied, one suggested with its reason', () => {
    const run = applyRun({
      structured: answer([
        finding({ where: 'Pricing', note_says: 'Costs $5', fix: 'Costs $6 a month.' }),
        finding({ where: 'History', note_says: 'Founded in 2019', fix: '' }),
      ]),
    });
    expect({ stdout: run.stdout.trim(), results: run.results?.[SLUG] }).toEqual({
      stdout: 'applied=1',
      results: [
        { status: 'fixed', before: 'Costs $5 a month.', after: 'Costs $6 a month.' },
        { status: 'suggested', reason: 'no corrected note was given' },
      ],
    });
  });

  it.each([
    [
      'a slug this run was not asked to check',
      { slugs: 'beta-post', structured: answer([finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })]) },
      "this run wasn't asked to check that article",
    ],
    [
      'an article missing from articles.json',
      { articles: BASE_ARTICLES.slice(1), structured: answer([finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })]) },
      "the article isn't in both content files",
    ],
    [
      'an article missing from article-notes.json',
      { notes: { 'beta-post': BASE_NOTES['beta-post'] }, structured: answer([finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })]) },
      "the article isn't in both content files",
    ],
    [
      'a where that is not a string',
      { structured: answer([finding({ where: 5, fix: 'Costs $6 a month.' })]) },
      "the answer didn't say which note",
    ],
    [
      'a heading no note has',
      { structured: answer([finding({ where: 'Pricing details' })]) },
      'no note has that heading',
    ],
    [
      'a section note the two files disagree on',
      {
        articles: [
          { ...BASE_ARTICLES[0], sectionNotes: { ...(BASE_ARTICLES[0].sectionNotes as object), Pricing: 'Costs $7 a month.' } },
          BASE_ARTICLES[1],
        ],
        structured: answer([finding()]),
      },
      'the two content files disagree on that note',
    ],
    [
      'a summary the two files disagree on',
      {
        articles: [{ ...BASE_ARTICLES[0], summary: 'Alpha launched in 2019 for $5.' }, BASE_ARTICLES[1]],
        structured: answer([finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })]),
      },
      'the two content files disagree on that note',
    ],
    [
      'an empty corrected note',
      { structured: answer([finding({ fix: '   ' })]) },
      'no corrected note was given',
    ],
    [
      'a corrected note with no fix field at all',
      { structured: answer([finding({ fix: undefined })]) },
      'no corrected note was given',
    ],
    [
      'a corrected note over 800 characters',
      { structured: answer([finding({ fix: 'Costs $6 a month. '.repeat(50) })]) },
      'the corrected note is over 800 characters',
    ],
    [
      'a corrected note with a line break',
      { structured: answer([finding({ fix: 'Costs $6\na month.' })]) },
      "the corrected note isn't plain one-line text",
    ],
    [
      'a corrected note with markup',
      { structured: answer([finding({ fix: 'Costs <b>$6</b> a month.' })]) },
      "the corrected note isn't plain one-line text",
    ],
    [
      'a corrected note with a backtick',
      { structured: answer([finding({ fix: 'Costs `$6` a month.' })]) },
      "the corrected note isn't plain one-line text",
    ],
    [
      'a corrected note with a control character',
      { structured: answer([finding({ fix: 'Costs $6\u0007 a month.' })]) },
      "the corrected note isn't plain one-line text",
    ],
    [
      'a corrected note identical to the note',
      { structured: answer([finding({ fix: 'Costs $5 a month.' })]) },
      'the corrected note is the same as the note',
    ],
    [
      'quoted words that are not in the note',
      { structured: answer([finding({ note_says: 'Costs $9', fix: 'Costs $6 a month.' })]) },
      "the words it quoted aren't in that note",
    ],
  ] as Array<[string, ApplyOpts, string]>)('refuses %s: a suggestion with the reason, and no file changes', (_label, opts, reason) => {
    const run = applyRun(opts);
    expect({
      status: run.status,
      stdout: run.stdout.trim(),
      results: run.results,
      unchanged: unchanged(run),
    }).toEqual({
      status: 0,
      stdout: 'applied=0',
      results: { [(JSON.parse(opts.structured ?? '{}').articles?.[0]?.slug as string) ?? SLUG]: [{ status: 'suggested', reason }] },
      unchanged: true,
    });
  });

  it('accepts a corrected note of exactly 800 characters and refuses 801', () => {
    const at = (n: number) => 'Costs $6 a month. '.repeat(Math.ceil(n / 18)).slice(0, n).trimEnd().padEnd(n, '.');
    const ok = applyRun({ structured: answer([finding({ fix: at(800), note_says: 'Costs $5' })]) });
    const over = applyRun({ structured: answer([finding({ fix: at(801), note_says: 'Costs $5' })]) });
    expect({
      okLength: at(800).length,
      okStatus: ok.results?.[SLUG]?.[0]?.status,
      overStatus: over.results?.[SLUG]?.[0]?.status,
      overReason: over.results?.[SLUG]?.[0]?.reason,
    }).toEqual({
      okLength: 800,
      okStatus: 'fixed',
      overStatus: 'suggested',
      overReason: 'the corrected note is over 800 characters',
    });
  });

  it.each([
    ['not JSON', 'nope'],
    ['an empty string', ''],
    ['the JSON null', 'null'],
    ['an object with no articles array', '{"articles":"none"}'],
    ['an empty articles array', '{"articles":[]}'],
    ['an empty object', '{}'],
  ])('invalid or empty STRUCTURED (%s): exits 0, writes {} to OUT, applies nothing', (_label, structured) => {
    const run = applyRun({ structured });
    expect({
      status: run.status,
      stdout: run.stdout.trim(),
      outRaw: run.outRaw,
      unchanged: unchanged(run),
    }).toEqual({ status: 0, stdout: 'applied=0', outRaw: '{}', unchanged: true });
  });

  it('skips an entry with no string slug and treats findings: null as none', () => {
    const structured = JSON.stringify({
      articles: [{ notes_checked: 1, findings: [] }, { slug: SLUG, notes_checked: 3, findings: null }, null],
    });
    const run = applyRun({ structured });
    expect({ status: run.status, stdout: run.stdout.trim(), results: run.results }).toEqual({
      status: 0,
      stdout: 'applied=0',
      results: { [SLUG]: [] },
    });
  });

  it.each([
    ['article-notes.json compact (no indent)', { rawNotes: JSON.stringify(BASE_NOTES) }, 'article-notes.json'],
    ['articles.json without its final newline', { rawArticles: jsonFile(BASE_ARTICLES).trimEnd() }, 'articles.json'],
  ])('a content file that would not round-trip (%s) is refused for every finding, and neither file is written', (_label, files, name) => {
    const run = applyRun({
      ...files,
      structured: answer([finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })]),
    });
    const reason = run.results?.[SLUG]?.[0]?.reason;
    expect({
      status: run.status,
      stdout: run.stdout.trim(),
      statuses: run.results?.[SLUG]?.map((r) => r.status),
      reasonMatches: typeof reason === 'string' && reason.startsWith("the content files couldn't be edited safely") && reason.includes(`${name} isn't in the expected format`),
      unchanged: unchanged(run),
    }).toEqual({ status: 0, stdout: 'applied=0', statuses: ['suggested'], reasonMatches: true, unchanged: true });
  });

  it('a second finding on a note already fixed this run is a suggestion; the first fix stays', () => {
    const run = applyRun({
      structured: answer([
        finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' }),
        finding({ where: 'summary', note_says: '$5', fix: 'Alpha launched in 2020 for $6.' }),
      ]),
    });
    expect({
      stdout: run.stdout.trim(),
      results: run.results?.[SLUG],
      summary: run.notes[SLUG]?.summary,
      articlesSummary: run.articles[0]?.summary,
    }).toEqual({
      stdout: 'applied=1',
      results: [
        { status: 'fixed', before: 'Alpha launched in 2020 for $5.', after: 'Alpha launched in 2021 for $5.' },
        { status: 'suggested', reason: 'another correction already changed that note' },
      ],
      summary: 'Alpha launched in 2021 for $5.',
      articlesSummary: 'Alpha launched in 2021 for $5.',
    });
  });

  it('a different note of the same article in the same run is still fixed', () => {
    const run = applyRun({
      structured: answer([
        finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' }),
        finding({ where: 'Pricing', note_says: 'Costs $5', fix: 'Costs $6 a month.' }),
      ]),
    });
    expect({
      stdout: run.stdout.trim(),
      statuses: run.results?.[SLUG]?.map((r) => r.status),
      pricing: (run.notes[SLUG]?.sections as Record<string, string>).Pricing,
      articlesPricing: (run.articles[0]?.sectionNotes as Record<string, string>).Pricing,
    }).toEqual({
      stdout: 'applied=2',
      statuses: ['fixed', 'fixed'],
      pricing: 'Costs $6 a month.',
      articlesPricing: 'Costs $6 a month.',
    });
  });

  it.each([
    ['articles.json is an object, not an array', { articles: { 'alpha-post': BASE_ARTICLES[0] } }],
    ['article-notes.json is null', { rawNotes: 'null\n' }],
    ['article-notes.json is a number', { rawNotes: '5\n' }],
    ['article-notes.json is an array', { rawNotes: '[]\n' }],
  ] as Array<[string, ApplyOpts]>)('%s: refuses every finding with "unexpected shape", exits 0, writes OUT, changes no file', (_label, files) => {
    const run = applyRun({
      ...files,
      structured: answer([finding({ where: 'summary', note_says: 'launched in 2020', fix: 'Alpha launched in 2021 for $5.' })]),
    });
    const reason = run.results?.[SLUG]?.[0]?.reason;
    expect({
      status: run.status,
      stdout: run.stdout.trim(),
      outWritten: run.outRaw !== undefined,
      statuses: run.results?.[SLUG]?.map((r) => r.status),
      reasonMentionsShape: typeof reason === 'string' && reason.includes('unexpected shape'),
      unchanged: unchanged(run),
    }).toEqual({
      status: 0,
      stdout: 'applied=0',
      outWritten: true,
      statuses: ['suggested'],
      reasonMentionsShape: true,
      unchanged: true,
    });
  });

  it('a finding whose findings is not an array does not crash the run when the content files are refused', () => {
    const run = applyRun({
      rawArticles: '{}\n',
      structured: JSON.stringify({ articles: [{ slug: SLUG, notes_checked: 1, findings: 'oops' }] }),
    });
    expect({ status: run.status, stdout: run.stdout.trim(), outWritten: run.outRaw !== undefined, unchanged: unchanged(run) }).toEqual({
      status: 0,
      stdout: 'applied=0',
      outWritten: true,
      unchanged: true,
    });
  });
});

// ---------------------------------------------------------------------------
// check.md: the checker's instructions match what apply.mjs can use
// ---------------------------------------------------------------------------

describe('check.md', () => {
  const text = fs.readFileSync(repoPath('.github/articles-check/check.md'), 'utf8');

  it('asks for one finding per note, with all its problems in one fix', () => {
    expect(text).toContain('One finding per note');
    expect(text).toContain('correct them all in one `fix`');
  });

  it('asks for a fix field that is the whole corrected note, one line of plain text', () => {
    expect({
      fixField: text.includes('`fix`: the whole corrected note'),
      oneLine: text.includes('One line of plain text'),
    }).toEqual({ fixField: true, oneLine: true });
  });
});
