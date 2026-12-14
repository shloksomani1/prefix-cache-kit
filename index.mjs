import { setTimeout as delay } from 'node:timers/promises';
import { checkCodex, createCodexSession } from './codex-session.mjs';
import { apiSettings, configuredApiKey, createApiClient, requireText } from './providers.mjs';
import { standardRate } from './prices.mjs';
import { validateRate, estimateCost } from './usage.mjs';

export { apiSettings, createApiClient, createCodexSession, estimateCost };
export { parseApiResponse } from './providers.mjs';
export { withAnthropicBreakpoint, withOpenAIBreakpoint } from './breakpoints.mjs';
export { combineCosts, PRICE_DATE, projectCost, standardRate } from './prices.mjs';
export { normalizeUsage, summarize } from './usage.mjs';

export function settingsFor(provider, options = {}) {
  if (provider !== 'codex') return apiSettings(provider, options);
  if (options.ttl !== undefined || options.maxOutputTokens !== undefined || options.cacheKey !== undefined
      || (options.cacheMode !== undefined && options.cacheMode !== 'auto')) {
    throw new Error('Codex manages caching and output limits. Use auto mode and omit TTL, cache key, and max output tokens.');
  }
  const model = options.model ?? 'gpt-6.2-sol';
  requireText(model, 'Model');
  return Object.freeze({ provider, model, cacheMode: 'auto' });
}

export function validateTasks(prefix, tasks) {
  requireText(prefix, 'Prefix');
  if (!Array.isArray(tasks) || tasks.length === 0) throw new Error('Tasks must be a nonempty array.');
  for (const [index, task] of tasks.entries()) requireText(task, `Task ${index + 1}`);
}

export async function checkSetup(provider = 'codex', options = {}) {
  const settings = settingsFor(provider, options);
  const { model, cacheMode, ttl } = settings;
  const info = { provider, model, cacheMode, ttl, remoteModelRequestsMade: 0 };
  if (provider === 'codex') return { ...info, ...await checkCodex() };
  return { ...info, ready: Boolean(configuredApiKey(settings, options.apiKey)), keyName: settings.keyName };
}

export async function createPrefixSession(options) {
  const { provider = 'codex', prefix, price, signal, paceMs = 0 } = options;
  const settings = settingsFor(provider, options);
  requireText(prefix, 'Prefix');
  if (!Number.isSafeInteger(paceMs) || paceMs < 0 || paceMs > 2147483647) {
    throw new Error('Pacing must be a nonnegative integer of milliseconds, up to 2147483647.');
  }
  const customRate = price ? { ...validateRate(price) } : undefined;
  signal?.throwIfAborted();
  const client = provider === 'codex' ? await createCodexSession(options) : createApiClient(provider, options);
  let count = 0;
  let closed = false;
  let running = false;
  let lastFinished;
  return Object.freeze({
    settings,
    async run(task, { signal: requestSignal = signal } = {}) {
      requireText(task, 'Task');
      requestSignal?.throwIfAborted();
      if (closed || running) throw new Error('This prefix session can process one task at a time.');
      running = true;
      try {
        const wait = lastFinished === undefined ? 0 : paceMs - (performance.now() - lastFinished);
        if (wait > 0) await delay(wait, undefined, { signal: requestSignal });
        requestSignal?.throwIfAborted();
        count++;
        const result = await client.run(prefix, task, { signal: requestSignal });
        const rate = customRate ?? standardRate(settings, result.usage.inputTokens,
          { serviceTier: result.serviceTier, actualModel: result.model });
        return {
          ...result, task: count, provider, requestedModel: settings.model,
          ...(rate && { estimatedCost: estimateCost(result.usage, rate) }),
        };
      } finally {
        lastFinished = performance.now();
        running = false;
      }
    },
    async close() {
      if (running) throw new Error('Wait for the current task before closing the prefix session.');
      if (closed) return;
      closed = true;
      await client.close?.();
    },
  });
}

export async function* runBatch(options) {
  validateTasks(options.prefix, options.tasks);
  const tasks = [...options.tasks];
  const session = await createPrefixSession(options);
  try {
    for (const task of tasks) yield await session.run(task);
  } finally {
    await session.close();
  }
}
