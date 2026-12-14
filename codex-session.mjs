import { Codex } from './codex.mjs';
import { normalizeUsage } from './usage.mjs';
import { requireText } from './providers.mjs';

async function codexAccount(codex) {
  await codex.initialize();
  const { account } = await codex.call('account/read', { refreshToken: false });
  return account?.type;
}

export async function checkCodex() {
  const codex = new Codex();
  try {
    const accountType = await codexAccount(codex);
    return { ready: accountType === 'chatgpt', signIn: accountType ?? null };
  } finally {
    codex.close();
  }
}

export async function createCodexSession({
  model = 'gpt-6.2-sol', cwd = process.cwd(), onWarning = () => {},
} = {}) {
  requireText(model, 'Model');
  const codex = new Codex();
  let threadId;
  let previousTurnId;
  let closed = false;
  let running = false;
  let failed = false;

  async function close() {
    if (running) throw new Error('Wait for the current Codex task before closing the session.');
    if (closed) return;
    closed = true;
    try {
      if (threadId) await codex.call('thread/archive', { threadId }, 10000);
    } catch {
      onWarning(`Could not archive the tool-created Codex thread ${threadId}.`);
    } finally {
      codex.close();
    }
  }

  try {
    if (await codexAccount(codex) !== 'chatgpt') throw new Error('Use codex login to sign in with a ChatGPT account.');
    const session = await codex.call('thread/start', {
      model, modelProvider: 'openai', cwd, sandbox: 'read-only',
      approvalPolicy: 'never', environments: [], historyMode: 'paginated',
    });
    threadId = session.thread.id;
    if (session.model !== model) throw new Error(`Codex selected ${session.model} instead of ${model}.`);
    return Object.freeze({
      settings: Object.freeze({ provider: 'codex', model, cacheMode: 'auto' }),
      close,
      async run(prefix, task, { signal } = {}) {
        requireText(prefix, 'Prefix');
        requireText(task, 'Task');
        signal?.throwIfAborted();
        if (closed || failed || running) throw new Error('Codex session is unavailable for a new task.');
        running = true;
        try {
          if (previousTurnId) {
            // Reset just this tool-owned thread while preserving its cache identity.
            await codex.call('thread/revert', { threadId, beforeTurnId: previousTurnId });
          }
          const turn = await codex.turn(threadId, `${prefix}\n\n${task}`, { signal });
          previousTurnId = turn.turnId;
          if (typeof turn.text !== 'string') throw new Error('Codex returned no final text.');
          return { output: turn.text, model, complete: true, usage: normalizeUsage(turn.usage) };
        } catch (error) {
          failed = true;
          throw error;
        } finally {
          running = false;
        }
      },
    });
  } catch (error) {
    await close();
    throw error;
  }
}
