import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

function launch() {
  const args = ['app-server', '--stdio'];
  if (process.env.CODEX_BIN) {
    if (!isAbsolute(process.env.CODEX_BIN)) throw new Error('CODEX_BIN must be a full executable path.');
    return spawn(process.env.CODEX_BIN, args);
  }
  if (process.platform === 'win32') {
    for (const raw of (process.env.PATH ?? '').split(delimiter)) {
      const directory = raw.trim().replace(/^"|"$/g, '');
      if (!isAbsolute(directory)) continue;
      const nativeBin = join(directory, 'codex.exe');
      if (existsSync(nativeBin)) return spawn(nativeBin, args);
      const npmModules = basename(directory).toLowerCase() === '.bin' ? dirname(directory) : join(directory, 'node_modules');
      const npmBin = join(npmModules, '@openai', 'codex', 'bin', 'codex.js');
      if (existsSync(npmBin)) return spawn(process.execPath, [npmBin, ...args]);
    }
    throw new Error('Codex CLI was not found on PATH. Install Codex or set CODEX_BIN.');
  }
  return spawn('codex', args);
}

export class Codex {
  #process = launch();
  #pending = new Map();
  #nextId = 1;
  #active;
  #failure;

  constructor() {
    this.#process.stderr.resume();
    this.#process.stdin.on('error', error => this.#fail(error));
    this.#process.on('error', error => this.#fail(error));
    this.#process.on('exit', (code, signal) => {
      this.#fail(new Error(`Codex app-server exited (${signal ?? code}).`));
    });
    createInterface({ input: this.#process.stdout }).on('line', line => {
      try {
        this.#receive(JSON.parse(line));
      } catch (error) {
        this.#fail(error);
      }
    });
  }

  #fail(error) {
    this.#failure ??= error;
    for (const request of this.#pending.values()) request.reject(error);
    this.#active?.reject(error);
  }

  #send(message) {
    if (this.#failure) throw this.#failure;
    this.#process.stdin.write(JSON.stringify(message) + '\n');
  }

  #receive(message) {
    const { id, method, params } = message;
    if (id !== undefined && method) {
      // This client has no interactive prompts or client-provided tools.
      this.#send({ id, error: { code: -32601, message: 'Interactive requests are unavailable.' } });
      return;
    }
    const request = this.#pending.get(id);
    if (request) {
      if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
      else request.resolve(message.result);
      return;
    }
    const active = this.#active;
    if (!active || params?.threadId !== active.threadId) return;
    if (active.turnId && (params.turnId ?? params.turn?.id) !== active.turnId) return;
    if (method === 'thread/tokenUsage/updated') active.usage = params.tokenUsage.total;
    if (method === 'item/completed' && params.item.type === 'agentMessage') {
      if (!params.item.phase || params.item.phase === 'final_answer') active.text = params.item.text;
    }
    if (method === 'turn/completed') {
      if (params.turn.status !== 'completed') {
        active.reject(new Error(params.turn.error?.message ?? `Turn ${params.turn.status}`));
        return;
      }
      active.resolve({ turnId: params.turn.id, usage: active.usage, text: active.text });
    }
  }

  async call(method, params, timeoutMs = 45000) {
    const id = this.#nextId++;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${method} timed out.`)), timeoutMs);
        this.#pending.set(id, { method, resolve, reject });
        this.#send({ method, id, params });
      });
    } finally {
      clearTimeout(timer);
      this.#pending.delete(id);
    }
  }

  async initialize() {
    await this.call('initialize', {
      clientInfo: { name: 'prompt-cache', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
    this.#send({ method: 'initialized' });
  }

  async turn(threadId, text, { signal } = {}) {
    signal?.throwIfAborted();
    let timer;
    const completed = new Promise((resolve, reject) => {
      this.#active = { threadId, resolve, reject };
      timer = setTimeout(() => reject(new Error('The Codex turn timed out after 5 minutes.')), 300000);
    });
    const interrupt = () => {
      const active = this.#active;
      if (active?.threadId !== threadId || !active.turnId || active.interruptSent) return;
      active.interruptSent = true;
      this.call('turn/interrupt', { threadId, turnId: active.turnId }, 10000)
        .catch(error => active.reject(error));
    };
    signal?.addEventListener('abort', interrupt, { once: true });
    const started = this.call('turn/start', {
      threadId,
      serviceTierForTurn: 'default',
      input: [{ type: 'text', text, text_elements: [] }],
    }).then(({ turn }) => {
      if (this.#active?.threadId === threadId) this.#active.turnId = turn.id;
      if (signal?.aborted) interrupt();
    });
    try {
      const [, result] = await Promise.all([started, completed]);
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      signal?.removeEventListener('abort', interrupt);
      clearTimeout(timer);
      this.#active = undefined;
    }
  }

  close() {
    this.#process.stdin.end();
    const timer = setTimeout(() => this.#process.kill(), 3000);
    timer.unref();
    this.#process.once('exit', () => clearTimeout(timer));
  }
}
