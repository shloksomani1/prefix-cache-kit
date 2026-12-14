import assert from 'node:assert/strict';
import test from 'node:test';
import {
  combineCosts, estimateCost, normalizeUsage, projectCost, settingsFor, standardRate, summarize,
} from '../index.mjs';
import { compare, fixture } from '../benchmark.mjs';

const rate = { unit: 'USD', input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10 };
const cold = { inputTokens: 12300, cachedInputTokens: 0, cacheWriteInputTokens: 12000, outputTokens: 100 };
const warm = { inputTokens: 12300, cachedInputTokens: 12000, cacheWriteInputTokens: 0, outputTokens: 100 };

test('cache writes can cost more for one turn while repeat reads save the whole batch money', () => {
  const first = estimateCost(cold, rate);
  const replay = estimateCost(warm, rate);
  assert.equal(first.noCache, 0.0256);
  assert.equal(first.measured, 0.0316);
  assert.ok(first.savings < 0);
  assert.equal(replay.measured, 0.0028);
  const stats = summarize([cold, warm], rate);
  assert.equal(stats.requests, 2);
  assert.equal(stats.inputTokens, 24600);
  assert.equal(stats.uncachedInputTokens, 600);
  assert.equal(stats.estimatedCost.measured, 0.0344);
  assert.ok(stats.estimatedCost.savings > 0);
});

test('does not silently double-count inputs, accept impossible values, or claim unknown pricing', () => {
  assert.throws(() => normalizeUsage({ ...warm, cacheWriteInputTokens: 1000 }), /valid token usage/);
  assert.throws(() => normalizeUsage({ ...warm, outputTokens: -1 }), /valid token usage/);
  assert.throws(() => normalizeUsage({ ...warm, inputTokens: 2 ** 53 }), /valid token usage/);
  assert.throws(() => estimateCost(warm, { ...rate, cacheWrite: NaN }), /per million/);
  assert.equal(standardRate(settingsFor('openai', { model: 'gpt-5.5' }), 1000), undefined);
  assert.equal(standardRate(settingsFor('openai'), 1000, { serviceTier: 'priority' }), undefined);
  assert.equal(standardRate(settingsFor('openai'), 1000, { actualModel: 'new-model' }), undefined);
  assert.deepEqual(standardRate(settingsFor('openai'), 1000, { actualModel: 'gpt-6.2-sol-2026-12-01' }), rate);
  assert.equal(combineCosts([estimateCost(cold, rate), undefined]), undefined);
});

test('prices short and long OpenAI requests independently', () => {
  const settings = settingsFor('openai', { ttl: '12h' });
  assert.deepEqual(standardRate(settings, 272000), { ...rate, cacheWrite: 5 });
  assert.deepEqual(standardRate(settings, 272001), { unit: 'USD', input: 4, cacheRead: 0.2, cacheWrite: 10, output: 15 });
});

test('prices Gemini 3.6 with dated standard rates and no managed storage', () => {
  const settings = settingsFor('gemini');
  assert.deepEqual(standardRate(settings, 4096, { at: new Date('2026-12-31T23:59:59Z') }), {
    unit: 'USD', input: 0.75, cacheRead: 0.075, cacheWrite: 0.75, output: 3.75,
  });
  assert.deepEqual(standardRate(settings, 4096, { at: new Date('2027-01-01T00:00:00Z') }), {
    unit: 'USD', input: 1.5, cacheRead: 0.15, cacheWrite: 1.5, output: 7.5,
  });
});

test('scenario arithmetic includes one write per miss for OpenAI and Claude', () => {
  const scenario = { prefixTokens: 12000, taskTokens: 300, outputTokens: 100, requests: 10, misses: 2 };
  const plan = projectCost(settingsFor('anthropic', { ttl: '1h' }), scenario);
  assert.equal(plan.assumptions.hits, 8);
  assert.equal(plan.assumptions.writes, 2);
  assert.equal(plan.usage.cacheWriteInputTokens, 24000);
  assert.equal(plan.estimatedCost.measured, 0.1216);
  const off = projectCost(settingsFor('openai', { cacheMode: 'off' }), { ...scenario, misses: 10 });
  assert.equal(off.estimatedCost.savings, 0);
  assert.throws(() => projectCost(settingsFor('openai'), { ...scenario, misses: 11 }), /no more misses/);
});

test('the plan avoids projecting discounts for prefixes below documented floors', () => {
  const scenario = { prefixTokens: 800, taskTokens: 72, outputTokens: 51, requests: 20 };
  const open = projectCost(settingsFor('openai'), scenario);
  assert.deepEqual(open.eligibility, { minimumPrefixTokens: 1024, eligibleBySize: false });
  assert.equal(open.assumptions.misses, 20);
  assert.equal(open.usage.cacheWriteInputTokens, 0);
  assert.equal(open.estimatedCost.savings, 0);
  const claude = projectCost(settingsFor('anthropic'), scenario);
  assert.deepEqual(claude.eligibility, { minimumPrefixTokens: 512, eligibleBySize: true });
  assert.equal(claude.assumptions.hits, 19);
});

test('benchmark isolates reclassification from output token changes', () => {
  const result = usage => ({ complete: true, output: 'CODE', usage, estimatedCost: estimateCost(usage, rate) });
  const replay = result({ ...warm, outputTokens: 200 });
  const comparison = compare(result(cold), replay, 'CODE', { rate });
  assert.equal(comparison.pass, true);
  assert.equal(comparison.outputTokensMatch, false);
  assert.ok(comparison.fixedOutputCostReductionPercent > comparison.estimatedCostReductionPercent);
  assert.equal(compare(result(cold), replay, ' CODE').pass, false);
  assert.equal(compare(result(cold), result(cold), 'CODE').pass, false);
  const shorter = result({ ...warm, inputTokens: 12200 });
  assert.equal(compare(result(cold), shorter, 'CODE').pass, false);
});

test('benchmark holds dictionary material fixed while checking a changed question', () => {
  const cases = fixture('codex', true);
  assert.notEqual(cases.prefix, fixture('codex', true).prefix);
  assert.equal(cases.tasks[0], cases.tasks[1]);
  assert.notEqual(cases.tasks[1], cases.tasks[2]);
  assert.ok(cases.prefix.includes(cases.answer));
  assert.ok(cases.prefix.includes(cases.otherAnswer));
  const first = { complete: true, output: 'CODE', usage: cold };
  const replay = { ...first, usage: warm };
  assert.equal(compare(first, replay, 'CODE', { different: replay, expectedDifferent: 'OTHER' }).pass, false);
});
