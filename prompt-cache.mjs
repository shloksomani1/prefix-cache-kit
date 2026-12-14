#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Codex } from './codex.mjs';
import { compare, compose, fixture, report } from './cache.mjs';

const help = `Usage
  node prompt-cache.mjs benchmark [--model gpt-6.2-sol]
  node prompt-cache.mjs run --prefix context.txt --tasks tasks.json [--model gpt-6.2-sol]

Sign in with ChatGPT in Codex CLI. Requires Node.js 20+ and a current Codex CLI.
benchmark makes two live model calls. run makes one per task in the JSON array.
Results and token usage are written as JSON Lines.`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: 'string', default: 'gpt-6.2-sol' },
      prefix: { type: 'string' },
      tasks: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !positionals.length) {
    console.log(help);
    return;
  }
  const [mode] = positionals;
  const benchmark = mode === 'benchmark';
  if (positionals.length !== 1 || !['run', 'benchmark'].includes(mode)) throw new Error(help);
  if (benchmark && (values.prefix !== undefined || values.tasks !== undefined)) {
    throw new Error('Use --prefix and --tasks with run.');
  }
  const job = benchmark ? fixture() : await readJob(values);
  const codex = new Codex();
  let threadId;
  try {
    await codex.initialize();
    const { account } = await codex.call('account/read', { refreshToken: false });
    if (account?.type !== 'chatgpt') throw new Error('Use codex login to sign in with a ChatGPT account.');
    const session = await codex.call('thread/start', {
      model: values.model, modelProvider: 'openai',
      cwd: process.cwd(), sandbox: 'read-only', approvalPolicy: 'never', environments: [],
      historyMode: 'paginated',
    });
    threadId = session.thread.id;
    if (session.model !== values.model) {
      throw new Error(`Codex selected ${session.model} instead of ${values.model}.`);
    }
    const results = [];
    let previousTurnId;
    for (const [index, task] of job.tasks.entries()) {
      if (previousTurnId) {
        // Reuse the cache identity while resetting this tool-owned thread to its starting state.
        await codex.call('thread/revert', { threadId, beforeTurnId: previousTurnId });
      }
      const turn = await codex.turn(threadId, compose(job.prefix, task));
      previousTurnId = turn.turnId;
      if (typeof turn.text !== 'string') throw new Error('Codex returned no final text.');
      const result = { task: index + 1, model: session.model, output: turn.text, ...report(turn.usage, session.model) };
      console.log(JSON.stringify(result));
      if (benchmark) results.push(result);
    }
    if (benchmark) {
      const comparison = compare(...results, job.answer);
      console.log(JSON.stringify({ benchmark: comparison }));
      if (!comparison.pass) process.exitCode = 2;
    }
  } finally {
    try {
      if (threadId) await codex.call('thread/archive', { threadId }, 10000);
    } catch (error) {
      console.error(`Could not archive the tool's thread ${threadId}. ${error.message}`);
    } finally {
      codex.close();
    }
  }
}

async function readJob({ prefix: prefixPath, tasks: tasksPath }) {
  if (!prefixPath || !tasksPath) throw new Error('run requires --prefix and --tasks.');
  const [prefix, taskFile] = await Promise.all([readFile(prefixPath, 'utf8'), readFile(tasksPath, 'utf8')]);
  const tasks = JSON.parse(taskFile.replace(/^\uFEFF/, ''));
  if (!prefix.trim() || !Array.isArray(tasks) || !tasks.length
      || tasks.some(task => typeof task !== 'string' || !task.trim())) {
    throw new Error('Provide a nonempty UTF-8 prefix file and a JSON array of nonempty task strings.');
  }
  return { prefix, tasks };
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
