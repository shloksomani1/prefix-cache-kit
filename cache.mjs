import { randomUUID } from 'node:crypto';

// Standard-speed Codex credit rates per million tokens, 2026-12-14.
const rates = new Map([
  ['gpt-6.3-astra', [200, 10, 1000]],
  ['gpt-6.2-astra', [200, 10, 1000]],
  ['gpt-6.2-sol', [50, 2.5, 250]],
  ['gpt-6.1-sol', [50, 2.5, 250]],
  ['gpt-6.1-terra', [25, 1.25, 125]],
  ['gpt-6-astra', [250, 25, 1250]],
  ['gpt-6-sol', [50, 5, 250]],
  ['gpt-6-luna', [2.5, 0.25, 12.5]],
  ['gpt-5.6-sol', [125, 12.5, 750]],
  ['gpt-5.6-terra', [50, 5, 300]],
  ['gpt-5.6-luna', [5, 0.5, 30]],
]);

export function compose(prefix, task) {
  return `${prefix}\n\n${task}`;
}

export function report(usage, model) {
  const { inputTokens, cachedInputTokens, outputTokens } = usage ?? {};
  if (![inputTokens, cachedInputTokens, outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)
      || cachedInputTokens > inputTokens || inputTokens === 0) {
    throw new Error('Codex did not provide a valid token usage breakdown.');
  }
  const uncachedInputTokens = inputTokens - cachedInputTokens;
  const result = { inputTokens, cachedInputTokens, uncachedInputTokens, outputTokens };
  const rate = rates.get(model);
  if (!rate) return result;
  const [uncached, cached, output] = rate;
  const estimatedCredits = (uncachedInputTokens * uncached + cachedInputTokens * cached + outputTokens * output) / 1e6;
  const allUncachedEstimatedCredits = (inputTokens * uncached + outputTokens * output) / 1e6;
  return { ...result, estimatedCredits, allUncachedEstimatedCredits };
}

export function fixture() {
  const answer = 'BLUE-CACHE-41';
  const rows = Array.from({ length: 180 }, (_, index) =>
    `Catalog record ${index + 1}. The item uses the standard storage, inventory, shipping, and auditing procedures.`);
  rows[116] = `Catalog record 117. Item PLUM-27 has release code ${answer}.`;
  const prefix = [`Catalog revision ${randomUUID()}.`, ...rows].join('\n');
  const task = 'What is the release code for PLUM-27? Return exactly the code and nothing else.';
  return { prefix, tasks: [task, task], answer };
}

export function compare(first, repeated, expected) {
  const inputTokensMatch = first.inputTokens === repeated.inputTokens;
  const outputTokensMatch = first.outputTokens === repeated.outputTokens;
  const outputMatches = first.output === expected && repeated.output === expected;
  const extraCachedTokens = repeated.cachedInputTokens - first.cachedInputTokens;
  const pass = inputTokensMatch && outputTokensMatch && outputMatches && extraCachedTokens > 0;
  const estimatedCostReductionPercent = pass && first.estimatedCredits && repeated.estimatedCredits !== undefined
    ? 100 * (first.estimatedCredits - repeated.estimatedCredits) / first.estimatedCredits
    : undefined;
  return { pass, inputTokensMatch, outputTokensMatch, outputMatches, extraCachedTokens, estimatedCostReductionPercent };
}
