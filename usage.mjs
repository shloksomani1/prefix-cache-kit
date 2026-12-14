const codexCreditRates = new Map([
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

export function codexRate(model) {
  const rates = codexCreditRates.get(model);
  if (!rates) return undefined;
  const [input, cacheRead, output] = rates;
  return { unit: 'credits', input, cacheRead, cacheWrite: input, output };
}

export function normalizeUsage(usage) {
  const { inputTokens, cachedInputTokens, cacheWriteInputTokens = 0, outputTokens } = usage ?? {};
  const counts = [inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens];
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)
      || inputTokens < 1 || cachedInputTokens + cacheWriteInputTokens > inputTokens) {
    throw new Error('The provider did not report a valid token usage breakdown.');
  }
  return {
    inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens,
    uncachedInputTokens: inputTokens - cachedInputTokens - cacheWriteInputTokens,
  };
}

export function validateRate(rate) {
  if (!rate || !['USD', 'credits'].includes(rate.unit)
      || !['input', 'cacheRead', 'cacheWrite', 'output'].every(key => Number.isFinite(rate[key]) && rate[key] >= 0)) {
    throw new Error('A rate needs unit (USD or credits), input, cacheRead, cacheWrite, and output prices per million tokens.');
  }
  return rate;
}

export function estimateCost(usage, rate) {
  const tokens = normalizeUsage(usage);
  const { unit, input, cacheRead, cacheWrite, output } = validateRate(rate);
  const outputCost = tokens.outputTokens * output;
  const noCache = (tokens.inputTokens * input + outputCost) / 1e6;
  const measured = (
    tokens.uncachedInputTokens * input + tokens.cachedInputTokens * cacheRead
    + tokens.cacheWriteInputTokens * cacheWrite + outputCost
  ) / 1e6;
  const savings = noCache - measured;
  return { unit, measured, noCache, savings, savingsPercent: noCache === 0 ? null : 100 * savings / noCache };
}

export class UsageAccumulator {
  #totals = { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0 };
  #keys = Object.keys(this.#totals);
  #requests = 0;

  get requests() {
    return this.#requests;
  }

  add(usage) {
    const normalized = normalizeUsage(usage);
    for (const key of this.#keys) this.#totals[key] += normalized[key];
    this.#requests++;
  }

  report(rate) {
    if (!this.#requests) throw new Error('A summary requires at least one result.');
    return {
      requests: this.#requests,
      ...normalizeUsage(this.#totals),
      cacheReadPercent: 100 * this.#totals.cachedInputTokens / this.#totals.inputTokens,
      ...(rate && { estimatedCost: estimateCost(this.#totals, rate) }),
    };
  }
}

export function summarize(results, rate) {
  if (!Array.isArray(results)) throw new Error('A summary requires an array of results.');
  const accumulated = new UsageAccumulator();
  for (const result of results) accumulated.add(result.usage ?? result);
  return accumulated.report(rate);
}
