import { randomUUID } from 'node:crypto';
import { estimateCost } from './usage.mjs';

export function fixture(provider, checkChangingTask) {
  const answer = 'BLUE-CACHE-41';
  const otherAnswer = 'RED-FRUIT-17';
  const rows = Array.from({ length: provider === 'codex' ? 180 : 440 }, (_, index) =>
    `Catalog record ${index + 1}. The item uses the standard storage, inventory, shipping, and auditing procedures.`);
  rows[116] = `Catalog record 117. Item PLUM-27 has release code ${answer}.`;
  rows[117] = `Catalog record 118. Item MANGO-28 has release code ${otherAnswer}.`;
  const prefix = [`Catalog revision ${randomUUID()}.`, ...rows].join('\n');
  const task = 'What is the release code for PLUM-27? Return exactly the code and nothing else.';
  const tasks = [task, task];
  if (checkChangingTask) tasks.push(task.replace('PLUM-27', 'MANGO-28'));
  return { prefix, tasks, answer, otherAnswer };
}

export function compare(first, replay, expected, { different, expectedDifferent, fresh, rate } = {}) {
  const inputTokensMatch = first.usage.inputTokens === replay.usage.inputTokens;
  const outputTokensMatch = first.usage.outputTokens === replay.usage.outputTokens;
  const outputMatches = first.complete && replay.complete && first.output === expected && replay.output === expected;
  const extraCachedTokens = replay.usage.cachedInputTokens - first.usage.cachedInputTokens;
  const changedTask = different && {
    outputMatches: different.complete && different.output === expectedDifferent,
    cachedInputTokens: different.usage.cachedInputTokens,
    extraCachedTokensOverFirst: different.usage.cachedInputTokens - first.usage.cachedInputTokens,
  };
  const freshSession = fresh && {
    outputMatches: fresh.complete && fresh.output === expected,
    inputTokensMatch: fresh.usage.inputTokens === replay.usage.inputTokens,
    cachedInputTokens: fresh.usage.cachedInputTokens,
    additionalHitsWithReuse: replay.usage.cachedInputTokens - fresh.usage.cachedInputTokens,
  };
  const pass = inputTokensMatch && outputMatches && extraCachedTokens > 0
    && (!changedTask || changedTask.outputMatches && changedTask.extraCachedTokensOverFirst > 0)
    && (!freshSession || freshSession.outputMatches && freshSession.inputTokensMatch && freshSession.additionalHitsWithReuse > 0);
  const start = first.estimatedCost?.measured;
  const estimatedCostReductionPercent = start && replay.estimatedCost
    ? 100 * (start - replay.estimatedCost.measured) / start
    : undefined;
  let fixedOutputCostReductionPercent;
  if (rate && inputTokensMatch) {
    const cold = estimateCost(first.usage, rate).measured;
    const warm = estimateCost({ ...replay.usage, outputTokens: first.usage.outputTokens }, rate).measured;
    if (cold) fixedOutputCostReductionPercent = 100 * (cold - warm) / cold;
  }
  return {
    pass, inputTokensMatch, outputTokensMatch, outputMatches, extraCachedTokens,
    estimatedCostReductionPercent, fixedOutputCostReductionPercent, changedTask, freshSession,
  };
}
