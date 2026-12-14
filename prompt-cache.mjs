#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { compare, fixture } from './benchmark.mjs';
import {
  checkSetup, combineCosts, createPrefixSession, PRICE_DATE, projectCost, runBatch,
  settingsFor, standardRate, validateTasks,
} from './index.mjs';
import { requireText } from './providers.mjs';
import { UsageAccumulator, validateRate } from './usage.mjs';

const help = `Prompt Cache — preserve the prompt, measure cache reuse

Usage
  prompt-cache run --prefix context.txt --tasks tasks.json [--provider codex]
  prompt-cache run --prefix context.txt --tasks tasks.json --dry-run
  prompt-cache stream --prefix context.txt
  prompt-cache doctor [--provider codex]
  prompt-cache benchmark [--provider codex] [--check-changing-task] [--compare-fresh]
  prompt-cache plan --prefix-tokens 10000 --task-tokens 200 --output-tokens 200 --requests 10

Use "node prompt-cache.mjs" when running from the source folder.
Providers  codex (default), openai, anthropic, gemini
Options    --model ID, --cache-mode auto|explicit|off, --ttl DURATION,
           --price rates.json, --max-output-tokens N, --pace-ms N, --cache-key KEY
Benchmark  --replay-attempts N (default 1)
Plan       --misses N (default 1)

Codex uses your existing ChatGPT sign-in. API providers use their own API keys.
Run writes one JSON line per live request, then a batch summary.
Stream reads one JSON string per line from standard input and reuses its session.
Benchmark makes two live calls. --check-changing-task and --compare-fresh each add a call.
Plan and --dry-run work offline. Doctor checks setup without running the model.`;

const optionTypes = {
  provider: { type: 'string', default: 'codex' },
  model: { type: 'string' },
  prefix: { type: 'string' },
  tasks: { type: 'string' },
  price: { type: 'string' },
  ttl: { type: 'string' },
  'cache-mode': { type: 'string' },
  'cache-key': { type: 'string' },
  'max-output-tokens': { type: 'string' },
  'prefix-tokens': { type: 'string' },
  'task-tokens': { type: 'string' },
  'output-tokens': { type: 'string' },
  requests: { type: 'string' },
  misses: { type: 'string' },
  'dry-run': { type: 'boolean' },
  'check-changing-task': { type: 'boolean' },
  'compare-fresh': { type: 'boolean' },
  'replay-attempts': { type: 'string' },
  'pace-ms': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

const planKeys = ['prefix-tokens', 'task-tokens', 'output-tokens', 'requests', 'misses'];
const emit = data => console.log(JSON.stringify(data));

async function main(signal) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: optionTypes });
  if (values.help || !positionals.length) {
    console.log(help);
    return;
  }
  const [mode] = positionals;
  if (positionals.length !== 1 || !['run', 'stream', 'doctor', 'benchmark', 'plan'].includes(mode)) throw new Error(help);
  if (mode !== 'run' && (values.tasks !== undefined || values['dry-run'] !== undefined)) {
    throw new Error('--tasks and --dry-run belong to run.');
  }
  if (!['run', 'stream'].includes(mode) && values.prefix !== undefined) {
    throw new Error('--prefix belongs to run and stream.');
  }
  if (mode !== 'benchmark' && (values['check-changing-task'] || values['compare-fresh']
      || values['replay-attempts'] !== undefined)) {
    throw new Error('--check-changing-task, --compare-fresh, and --replay-attempts belong to benchmark.');
  }
  if (values['compare-fresh'] && values.provider !== 'codex') {
    throw new Error('--compare-fresh compares new Codex threads and requires --provider codex.');
  }
  if (mode !== 'plan' && planKeys.some(key => values[key] !== undefined)) {
    throw new Error('Token counts and request scenarios belong to plan.');
  }
  const options = {
    provider: values.provider,
    signal,
    model: values.model,
    cacheMode: values['cache-mode'],
    cacheKey: values['cache-key'],
    ttl: values.ttl,
    maxOutputTokens: int(values['max-output-tokens'], '--max-output-tokens'),
    paceMs: int(values['pace-ms'], '--pace-ms') ?? (mode === 'benchmark' ? 3000 : undefined),
    price: values.price === undefined ? undefined : validateRate(await fileJson(values.price)),
  };
  const settings = settingsFor(options.provider, options);
  if (mode === 'doctor') {
    const setup = await checkSetup(options.provider, options);
    emit({ setup });
    if (!setup.ready) process.exitCode = 1;
    return;
  }
  if (mode === 'plan') {
    const plan = projectCost(settings, {
      prefixTokens: int(values['prefix-tokens'], '--prefix-tokens'),
      taskTokens: int(values['task-tokens'], '--task-tokens') ?? 0,
      outputTokens: int(values['output-tokens'], '--output-tokens') ?? 0,
      requests: int(values.requests, '--requests'),
      misses: int(values.misses, '--misses'),
    }, options.price);
    emit({ plan: { provider: settings.provider, model: settings.model, rateDate: options.price ? null : PRICE_DATE, ...plan } });
    return;
  }
  if (mode === 'stream') {
    if (!values.prefix) throw new Error('stream requires --prefix.');
    const prefix = await readUtf8(values.prefix);
    requireText(prefix, 'Prefix');
    await renderResults(streamTasks({ ...options, prefix, onWarning: console.error }), settings, options);
    return;
  }
  const benchmark = mode === 'benchmark';
  if (benchmark && settings.cacheMode === 'off') throw new Error('Benchmark requires caching to be enabled.');
  const job = benchmark ? fixture(options.provider, values['check-changing-task']) : await readJob(values);
  if (values['dry-run']) {
    emit({ dryRun: {
      provider: settings.provider, model: settings.model, cacheMode: settings.cacheMode, ttl: settings.ttl,
      prefixBytes: Buffer.byteLength(job.prefix), requests: job.tasks.length, remoteRequestsMade: 0,
    } });
    return;
  }
  const jobOptions = { ...options, ...job, onWarning: console.error };
  const compareFresh = values['compare-fresh'];
  const attempts = int(values['replay-attempts'], '--replay-attempts') ?? 1;
  if (attempts < 1) throw new Error('--replay-attempts must be positive.');
  const results = benchmark ? benchmarkResults(jobOptions, compareFresh, attempts) : runBatch(jobOptions);
  await renderResults(results, settings, options, {
    plannedRequests: benchmark ? undefined : job.tasks.length,
    maximumRequests: benchmark ? job.tasks.length + (compareFresh ? 1 : 0) + attempts - 1 : undefined,
    benchmark: benchmark ? job : undefined,
  });
}

function int(value, name) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error(`${name} expects a nonnegative integer.`);
  }
  return Number(value);
}

async function* streamTasks(options) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const closeLines = () => lines.close();
  options.signal?.addEventListener('abort', closeLines, { once: true });
  let lineNumber = 0;
  let session;
  try {
    for await (const line of lines) {
      options.signal?.throwIfAborted();
      lineNumber++;
      const entry = lineNumber === 1 ? line.replace(/^\uFEFF/, '') : line;
      if (!entry.trim()) continue;
      let task;
      try {
        task = JSON.parse(entry);
        requireText(task, 'Task');
      } catch {
        throw new Error(`Input line ${lineNumber} must contain a nonempty JSON string.`);
      }
      session ??= await createPrefixSession(options);
      yield await session.run(task);
    }
    options.signal?.throwIfAborted();
  } finally {
    options.signal?.removeEventListener('abort', closeLines);
    lines.close();
    process.stdin.pause();
    await session?.close();
  }
}

async function* benchmarkResults(options, compareFresh, attempts) {
  const [primary, , different] = options.tasks;
  const session = await createPrefixSession(options);
  let emitted = 0;
  try {
    const first = await session.run(primary);
    yield { ...first, benchmarkCase: 'first' };
    emitted++;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const replay = await session.run(primary);
      emitted++;
      yield { ...replay, benchmarkCase: 'replay', attempt };
      if (compare(first, replay, options.answer).pass) break;
    }
    if (different) {
      const changed = await session.run(different);
      emitted++;
      yield { ...changed, benchmarkCase: 'changed' };
    }
  } finally {
    await session.close();
  }
  if (compareFresh) {
    for await (const result of runBatch({ ...options, tasks: [options.tasks[0]] })) {
      yield { ...result, task: emitted + 1, benchmarkCase: 'fresh' };
    }
  }
}

async function renderResults(iterable, settings, options, { plannedRequests, maximumRequests, benchmark } = {}) {
  const results = [];
  const measurements = new UsageAccumulator();
  let batchCost;
  let incomplete = 0;
  try {
    for await (const result of iterable) {
      const { usage, estimatedCost, ...details } = result;
      const priorFields = estimatedCost?.unit === 'credits' ? {
        estimatedCredits: estimatedCost.measured, allUncachedEstimatedCredits: estimatedCost.noCache,
      } : undefined;
      emit({ ...details, ...usage, estimatedCost, ...priorFields });
      batchCost = measurements.requests === 0 ? estimatedCost : combineCosts([batchCost, estimatedCost]);
      measurements.add(usage);
      if (benchmark) results.push(result);
      if (!result.complete) incomplete++;
    }
    if (benchmark) {
      const byCase = Object.fromEntries(results.map(result => [result.benchmarkCase, result]));
      const { first, replay, changed: different, fresh } = byCase;
      const rate = options.price ?? standardRate(settings, first.usage.inputTokens,
        { serviceTier: first.serviceTier, actualModel: first.model });
      const comparison = compare(first, replay, benchmark.answer, { different, fresh, expectedDifferent: benchmark.otherAnswer, rate });
      emit({ benchmark: {
        ...comparison, attempts: results.filter(result => result.benchmarkCase === 'replay').length,
      } });
      if (!comparison.pass) process.exitCode = 2;
    }
    if (incomplete > 0 && !process.exitCode) process.exitCode = 2;
  } finally {
    if (measurements.requests) {
      emit({ summary: {
        ...measurements.report(), plannedRequests, maximumRequests, incomplete, estimatedCost: batchCost,
        rateDate: options.price ? null : PRICE_DATE,
      } });
    }
  }
}

async function readUtf8(path) {
  const bytes = await readFile(path);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${path} must contain valid UTF-8 text.`);
  }
}

async function fileJson(path) {
  const contents = await readUtf8(path);
  try {
    return JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Could not parse JSON from ${path}.`);
  }
}

async function readJob({ prefix: prefixPath, tasks: tasksPath }) {
  if (!prefixPath || !tasksPath) throw new Error('run requires --prefix and --tasks.');
  const [prefix, tasks] = await Promise.all([readUtf8(prefixPath), fileJson(tasksPath)]);
  validateTasks(prefix, tasks);
  return { prefix, tasks };
}

const cancellation = new AbortController();
const interrupt = () => cancellation.abort(new DOMException('Interrupted.', 'AbortError'));
process.once('SIGINT', interrupt);
main(cancellation.signal).catch(error => {
  console.error(error.message);
  process.exitCode = error.name === 'AbortError' ? 130 : 1;
}).finally(() => {
  process.removeListener('SIGINT', interrupt);
});
