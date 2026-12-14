import assert from 'node:assert/strict';
import test from 'node:test';
import { compare, compose, fixture, report } from './cache.mjs';

test('preserves the complete prefix and task, including whitespace and Unicode', () => {
  assert.equal(compose('  référence\r\n', '  उत्तर  '), '  référence\r\n\n\n  उत्तर  ');
});

test('charges each cache hit at the cached rate and includes output once', () => {
  const usage = { inputTokens: 10000, cachedInputTokens: 9000, outputTokens: 400 };
  assert.deepEqual(report(usage, 'gpt-6.2-sol'), {
    inputTokens: 10000, cachedInputTokens: 9000, uncachedInputTokens: 1000, outputTokens: 400,
    estimatedCredits: 0.1725, allUncachedEstimatedCredits: 0.6,
  });
  assert.equal(report(usage, 'unknown-model').estimatedCredits, undefined);
  assert.throws(() => report({ ...usage, cachedInputTokens: 10001 }, 'gpt-6.2-sol'), /valid token usage/);
});

test('verification requires greater cache reuse with equal token counts and exact output', () => {
  const first = { inputTokens: 10000, cachedInputTokens: 0, outputTokens: 9, output: 'CODE', estimatedCredits: 1 };
  const repeat = { ...first, cachedInputTokens: 9500, estimatedCredits: 0.1 };
  assert.equal(compare(first, repeat, 'CODE').estimatedCostReductionPercent, 90);
  assert.equal(compare(first, first, 'CODE').pass, false);
  assert.equal(compare(first, { ...repeat, output: ' CODE' }, 'CODE').pass, false);
  assert.equal(compare(first, { ...repeat, inputTokens: 9999 }, 'CODE').pass, false);
  assert.equal(compare(first, { ...repeat, outputTokens: 10 }, 'CODE').pass, false);
});

test('each live benchmark uses fresh reference text while replaying the same task', () => {
  const sample = fixture();
  assert.notEqual(sample.prefix, fixture().prefix);
  assert.ok(sample.prefix.includes(sample.answer));
  assert.equal(sample.tasks[0], sample.tasks[1]);
});
