import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../prompt-cache.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../test-support/fake-codex.cjs', import.meta.url));
const sdk = new URL('../index.mjs', import.meta.url).href;

async function runCLI(t, args, {
  outcome, mock = true, noCodex = false, stdin, entry = [cli], malformedPrefix, localNpm = false,
} = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'prompt-cache-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const prefix = '  Shared task reference 東京\r\n';
  await writeFile(join(cwd, 'prefix.txt'), malformedPrefix ?? prefix, 'utf8');
  await writeFile(join(cwd, 'tasks.json'), '\uFEFF["Question one", "Question two"]', 'utf8');
  const tracePath = join(cwd, 'trace.jsonl');
  if (mock) await copyFile(fixture, join(cwd, 'app-server'));
  const env = {
    ...process.env,
    CODEX_BIN: noCodex ? join(cwd, 'unavailable') : process.execPath,
    TEST_CODEX_TRACE: tracePath,
    ...(outcome && { TEST_CODEX_OUTCOME: outcome }),
  };
  if (localNpm) {
    const bin = join(cwd, 'node_modules', '.bin');
    const launcherDir = join(cwd, 'node_modules', '@openai', 'codex', 'bin');
    await mkdir(bin, { recursive: true });
    await mkdir(launcherDir, { recursive: true });
    await copyFile(fixture, join(launcherDir, 'codex.js'));
    delete env.CODEX_BIN;
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PATH') delete env[key];
    }
    env.PATH = bin + delimiter + process.env.PATH;
  }
  const result = await new Promise(resolve => {
    const child = execFile(process.execPath, [...entry, ...args], { cwd, env, timeout: 15000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code ?? error.signal ?? 1 : 0, stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
  const raw = await readFile(tracePath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return { ...result, prefix, trace: jsonLines(raw) };
}

function jsonLines(text) {
  return text.trim() ? text.trimEnd().split(/\r?\n/).map(line => JSON.parse(line)) : [];
}

const run = ['run', '--prefix', 'prefix.txt', '--tasks', 'tasks.json'];

test('CLI dry-run reads UTF-8 files, never starts Codex, and omits prompt text', async t => {
  const result = await runCLI(t, [...run, '--dry-run'], { noCodex: true });
  assert.equal(result.code, 0, result.stderr);
  const [{ dryRun }] = jsonLines(result.stdout);
  assert.equal(dryRun.prefixBytes, Buffer.byteLength(result.prefix));
  assert.equal(dryRun.requests, 2);
  assert.equal(dryRun.remoteRequestsMade, 0);
  assert.equal(result.stdout.includes('Shared task reference'), false);
  assert.deepEqual(result.trace, []);
});

test('CLI rejects invalid prefix bytes before starting a provider', async t => {
  const result = await runCLI(t, run, { malformedPrefix: Buffer.from([0xc3, 0x28]) });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /valid UTF-8 text/);
  assert.equal(result.trace.length, 0);
});

test('CLI reverts only its completed turn before the next task and archives its thread', async t => {
  const result = await runCLI(t, run);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.trace.map(row => row.method), [
    'initialize', 'initialized', 'account/read', 'thread/start', 'turn/start', 'thread/revert', 'turn/start', 'thread/archive',
  ]);
  const starts = result.trace.filter(row => row.method === 'turn/start');
  assert.equal(starts[0].params.input[0].text, `${result.prefix}\n\nQuestion one`);
  assert.equal(starts[1].params.input[0].text, `${result.prefix}\n\nQuestion two`);
  const [first, second, { summary }] = jsonLines(result.stdout);
  assert.equal(first.output, 'ANSWER 1');
  assert.equal(second.output, 'ANSWER 2');
  assert.equal(second.cachedInputTokens, 11000);
  assert.equal(second.uncachedInputTokens, 1000);
  assert.equal(summary.requests, 2);
  assert.equal(summary.inputTokens, 24000);
  assert.equal(summary.estimatedCost.unit, 'credits');
});

test('CLI retains completed results when the second turn fails and archives the thread', async t => {
  const result = await runCLI(t, run, { outcome: 'fail-second' });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Turn failed/);
  const [first, { summary }] = jsonLines(result.stdout);
  assert.equal(first.output, 'ANSWER 1');
  assert.equal(summary.requests, 1);
  assert.equal(summary.plannedRequests, 2);
  assert.equal(result.trace.at(-1).method, 'thread/archive');
});

test('CLI rejects a Codex API-key login before creating any thread', async t => {
  const result = await runCLI(t, run, { outcome: 'api-key' });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /codex login/);
  assert.equal(result.trace.some(row => row.method === 'thread/start'), false);
});

test('CLI doctor verifies a ChatGPT sign-in without making a model request', async t => {
  const result = await runCLI(t, ['doctor']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.trace.map(row => row.method), ['initialize', 'initialized', 'account/read']);
  const [{ setup }] = jsonLines(result.stdout);
  assert.equal(setup.ready, true);
  assert.equal(setup.remoteModelRequestsMade, 0);
});

test('Windows resolves a project-local npm Codex launcher without executing a shell shim',
  { skip: process.platform !== 'win32' }, async t => {
    const result = await runCLI(t, ['doctor'], { mock: false, localNpm: true });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.trace.map(row => row.method), ['initialize', 'initialized', 'account/read']);
  });

test('CLI cost planning works without a provider process or credentials', async t => {
  const args = ['plan', '--provider', 'openai', '--prefix-tokens', '12000', '--task-tokens', '300',
    '--output-tokens', '100', '--requests', '10'];
  const result = await runCLI(t, args, { noCodex: true });
  assert.equal(result.code, 0, result.stderr);
  const [{ plan }] = jsonLines(result.stdout);
  assert.equal(plan.usage.cacheWriteInputTokens, 12000);
  assert.equal(plan.estimatedCost.savings, 0.1992);
  assert.deepEqual(result.trace, []);
});

test('CLI stream handles JSON strings arriving over stdin and reuses the same thread', async t => {
  const result = await runCLI(t, ['stream', '--prefix', 'prefix.txt'], { stdin: '\uFEFF"first"\r\n\r\n"second"\r\n' });
  assert.equal(result.code, 0, result.stderr);
  const [first, second, { summary }] = jsonLines(result.stdout);
  assert.equal(first.cachedInputTokens, 0);
  assert.equal(second.cachedInputTokens, 11000);
  assert.equal(summary.requests, 2);
  assert.equal(result.trace.filter(row => row.method === 'thread/start').length, 1);
  assert.equal(result.trace.filter(row => row.method === 'thread/revert').length, 1);
});

test('CLI stream reports the invalid line without emitting its text or sending more turns', async t => {
  const result = await runCLI(t, ['stream', '--prefix', 'prefix.txt'], {
    stdin: '"Hello"\n{very private reference}\n"never sent"\n',
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Input line 2/);
  assert.equal(result.stderr.includes('very private'), false);
  assert.equal(result.trace.filter(row => row.method === 'turn/start').length, 1);
  assert.equal(result.trace.at(-1).method, 'thread/archive');
});

test('benchmark includes a paid replay miss, uses a bounded extra attempt, and checks a fresh thread', async t => {
  const result = await runCLI(t, [
    'benchmark', '--replay-attempts', '2', '--check-changing-task', '--compare-fresh', '--pace-ms', '0',
  ], { outcome: 'miss-first-replay' });
  assert.equal(result.code, 0, result.stderr);
  const rows = jsonLines(result.stdout);
  assert.deepEqual(rows.slice(0, -2).map(row => row.benchmarkCase), ['first', 'replay', 'replay', 'changed', 'fresh']);
  assert.equal(rows[1].cachedInputTokens, 0);
  assert.equal(rows[2].cachedInputTokens, 11000);
  assert.equal(rows[3].output, 'RED-FRUIT-17');
  assert.equal(rows.at(-2).benchmark.freshSession.additionalHitsWithReuse, 11000);
  assert.equal(rows.at(-1).summary.requests, 5);
  assert.equal(rows.at(-1).summary.inputTokens, 60000);
  assert.equal(result.trace.filter(row => row.method === 'thread/archive').length, 2);
});

test('an SDK abort interrupts the active Codex turn before archiving the tool thread', async t => {
  const entry = ['--input-type=module', '--eval', `
    import { readFile } from 'node:fs/promises';
    import { createPrefixSession } from ${JSON.stringify(sdk)};
    const aborter = new AbortController();
    const session = await createPrefixSession({ prefix: 'fixed prefix' });
    const timer = setInterval(async () => {
      const trace = await readFile(process.env.TEST_CODEX_TRACE, 'utf8');
      if (trace.includes('"method":"turn/start"')) aborter.abort();
    }, 25);
    try {
      await session.run('slow task', { signal: aborter.signal });
      process.exitCode = 2;
    } catch (error) {
      console.log(error.name);
      if (error.name !== 'AbortError') process.exitCode = 1;
    } finally {
      clearInterval(timer);
      await session.close();
    }
  `];
  const result = await runCLI(t, [], { entry, outcome: 'wait-for-interrupt' });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'AbortError');
  const interrupted = result.trace.find(row => row.method === 'turn/interrupt');
  assert.deepEqual(interrupted.params, { threadId: 'tool-owned', turnId: 'turn-1' });
  assert.equal(result.trace.at(-1).method, 'thread/archive');
});
