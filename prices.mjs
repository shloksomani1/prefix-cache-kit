import { codexRate, estimateCost, validateRate } from './usage.mjs';

// Direct, standard-speed text rates per million tokens checked on 2026-12-14.
export const PRICE_DATE = '2026-12-14';

const openai = new Map([
  ['gpt-6.3-astra', [8, 0.4, 40]],
  ['gpt-6.2-astra', [8, 0.4, 40]],
  ['gpt-6.2-sol', [2, 0.1, 10]],
  ['gpt-6.1-terra', [1, 0.05, 5]],
  ['gpt-6-luna', [0.1, 0.01, 0.5]],
]);

const anthropic = new Map([
  ['claude-sonnet-5-5', [2, 0.1, 10]],
  ['claude-sonnet-5', [2, 0.2, 10]],
  ['claude-sonnet-4-6', [3, 0.3, 15]],
]);

function usd(input, cacheRead, cacheWrite, output) {
  return { unit: 'USD', input, cacheRead, cacheWrite, output };
}

function minimumPrefixTokens(settings) {
  if (settings.provider === 'openai' && settings.modern) return 1024;
  if (settings.provider === 'gemini' && settings.model === 'gemini-3.6-flash') return 4096;
  if (settings.provider === 'anthropic') {
    if (settings.model === 'claude-sonnet-5-5') return 512;
    if (anthropic.has(settings.model)) return 1024;
  }
  return undefined;
}

export function standardRate(settings, inputTokens, { at = new Date(), serviceTier, actualModel } = {}) {
  const { provider, ttl } = settings;
  let { model } = settings;
  if (provider === 'codex') return codexRate(model);
  if (actualModel && typeof actualModel === 'string') {
    const normalized = actualModel.replace(/^models\//, '');
    if (normalized !== model && !normalized.startsWith(`${model}-`)) model = normalized;
  }
  if (serviceTier && !['default', 'standard', 'unspecified', 'SERVICE_TIER_UNSPECIFIED', 'STANDARD'].includes(serviceTier)) {
    return undefined;
  }
  if (provider === 'openai' && openai.has(model)) {
    const [input, read, output] = openai.get(model);
    const longContext = inputTokens > 272000;
    const scaledInput = longContext ? 2 * input : input;
    const writeMultiplier = ttl === '12h' ? 2.5 : 1.25;
    return usd(scaledInput, longContext ? 2 * read : read, scaledInput * writeMultiplier,
      longContext ? 1.5 * output : output);
  }
  if (provider === 'anthropic' && anthropic.has(model)) {
    const [input, read, output] = anthropic.get(model);
    return usd(input, read, input * (ttl === '1h' ? 2 : 1.25), output);
  }
  if (provider === 'gemini' && model === 'gemini-3.6-flash') {
    const promotional = at < new Date('2027-01-01T00:00:00Z');
    return promotional ? usd(0.75, 0.075, 0.75, 3.75) : usd(1.5, 0.15, 1.5, 7.5);
  }
  return undefined;
}

export function projectCost(settings, scenario, customRate) {
  const { prefixTokens, taskTokens, outputTokens, requests, misses = 1 } = scenario;
  for (const [field, value] of Object.entries({ prefixTokens, taskTokens, outputTokens, requests, misses })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${field} must be a nonnegative integer.`);
  }
  if (prefixTokens < 1 || requests < 1 || misses > requests) {
    throw new Error('Use a positive prefix and request count, with no more misses than requests.');
  }
  if (settings.cacheMode === 'off' && misses !== requests) {
    throw new Error('With cache mode off, set misses equal to requests.');
  }
  const rate = customRate ? validateRate(customRate) : standardRate(settings, prefixTokens + taskTokens);
  if (!rate) throw new Error('This model has no built-in rate. Supply a custom rate with --price.');
  const minimum = minimumPrefixTokens(settings);
  const eligibleBySize = minimum === undefined ? null : prefixTokens >= minimum;
  const billedMisses = eligibleBySize === false ? requests : misses;
  const hits = requests - billedMisses;
  const writes = settings.cacheMode !== 'off' && eligibleBySize !== false
    && (settings.provider === 'anthropic' || settings.provider === 'openai' && settings.modern)
    ? billedMisses : 0;
  const usage = {
    inputTokens: (prefixTokens + taskTokens) * requests,
    cachedInputTokens: prefixTokens * hits,
    cacheWriteInputTokens: prefixTokens * writes,
    outputTokens: outputTokens * requests,
  };
  return {
    assumptions: { prefixTokens, taskTokens, outputTokens, requests, hits, misses: billedMisses, writes },
    eligibility: { minimumPrefixTokens: minimum ?? null, eligibleBySize },
    usage,
    estimatedCost: estimateCost(usage, rate),
  };
}

export function combineCosts(costs) {
  if (!costs.length || costs.some(cost => !cost || cost.unit !== costs[0]?.unit)) return undefined;
  const measured = costs.reduce((total, cost) => total + cost.measured, 0);
  const noCache = costs.reduce((total, cost) => total + cost.noCache, 0);
  const savings = noCache - measured;
  return { unit: costs[0].unit, measured, noCache, savings, savingsPercent: noCache ? 100 * savings / noCache : null };
}
