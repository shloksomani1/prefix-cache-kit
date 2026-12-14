import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiClient, runBatch, settingsFor } from '../index.mjs';

const prefix = '\uFEFF  Référence: 東京\r\nContains two immutable lines.  ';
const task = '  What is the code?\n';
const ok = data => new Response(JSON.stringify(data));

function recordingFetch(reply) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url, ...options, body: JSON.parse(options.body) });
      return ok(reply);
    },
  };
}

const openaiReply = {
  status: 'completed', model: 'gpt-6.2-sol',
  output: [
    { type: 'reasoning', summary: [] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'CODE' }] },
  ],
  usage: {
    input_tokens: 10150, input_tokens_details: { cached_tokens: 8000, cache_write_tokens: 2000 },
    output_tokens: 15, output_tokens_details: { reasoning_tokens: 12 },
  },
};

test('OpenAI places the explicit boundary on the stable text and counts disjoint write and read tokens', async () => {
  const { calls, fetchImpl } = recordingFetch(openaiReply);
  const client = createApiClient('openai', { apiKey: 'test-only', ttl: '12h', cacheKey: 'team-example-v1', fetchImpl });
  const result = await client.run(prefix, task);
  const [{ url, body, headers, redirect }] = calls;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(headers.Authorization, 'Bearer test-only');
  assert.equal(redirect, 'error');
  assert.deepEqual(body.input, [{ role: 'user', content: [
    { type: 'input_text', text: prefix, prompt_cache_breakpoint: { mode: 'explicit' } },
    { type: 'input_text', text: task },
  ] }]);
  assert.deepEqual(body.prompt_cache_options, { mode: 'explicit', ttl: '12h' });
  assert.equal(body.store, false);
  assert.equal(body.prompt_cache_key, 'team-example-v1');
  assert.equal(result.output, 'CODE');
  assert.deepEqual(result.usage, {
    inputTokens: 10150, cachedInputTokens: 8000, cacheWriteInputTokens: 2000,
    uncachedInputTokens: 150, outputTokens: 15,
  });
});

test('OpenAI automatic mode leaves explicit markers out and keeps the prefix as its own message', async () => {
  for (const [model, expectedOptions] of [
    ['gpt-6.2-sol', { mode: 'implicit', ttl: '30m' }],
    ['gpt-5.5', undefined],
  ]) {
    const { calls, fetchImpl } = recordingFetch(openaiReply);
    const client = createApiClient('openai', { model, apiKey: 'test-only', cacheMode: 'auto', fetchImpl });
    await client.run(prefix, task);
    const { body } = calls[0];
    assert.deepEqual(body.prompt_cache_options, expectedOptions);
    assert.deepEqual(body.input.map(message => message.content), [
      [{ type: 'input_text', text: prefix }],
      [{ type: 'input_text', text: task }],
    ]);
  }
});

test('OpenAI supports a cache-free comparison request on eligible models', async () => {
  const { calls, fetchImpl } = recordingFetch(openaiReply);
  await createApiClient('openai', { apiKey: 'fake', cacheMode: 'off', fetchImpl }).run(prefix, task);
  assert.deepEqual(calls[0].body.prompt_cache_options, { mode: 'explicit' });
  assert.equal(calls[0].body.input[0].content[0].prompt_cache_breakpoint, undefined);
});

const anthropicReply = {
  model: 'claude-sonnet-5-5', stop_reason: 'end_turn',
  content: [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'CODE' }],
  usage: { input_tokens: 180, cache_read_input_tokens: 10100, cache_creation_input_tokens: 1500, output_tokens: 72 },
};

test('Claude caches the first content block and reconstructs total input from all three counters', async () => {
  const { calls, fetchImpl } = recordingFetch(anthropicReply);
  const client = createApiClient('anthropic', { apiKey: 'test-only', ttl: '1h', maxOutputTokens: 512, fetchImpl });
  const result = await client.run(prefix, task);
  const [{ url, body, headers }] = calls;
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(headers['x-api-key'], 'test-only');
  assert.deepEqual(body.messages, [{ role: 'user', content: [
    { type: 'text', text: prefix, cache_control: { type: 'ephemeral', ttl: '1h' } },
    { type: 'text', text: task },
  ] }]);
  assert.equal(body.max_tokens, 512);
  assert.equal(result.output, 'CODE');
  assert.equal(result.usage.inputTokens, 11780);
  assert.equal(result.usage.uncachedInputTokens, 180);
  assert.equal(result.usage.outputTokens, 72);
});

test('Claude leaves out the breakpoint in auto and off modes', async () => {
  for (const cacheMode of ['auto', 'off']) {
    const { calls, fetchImpl } = recordingFetch(anthropicReply);
    await createApiClient('anthropic', { apiKey: 'test-only', cacheMode, fetchImpl }).run(prefix, task);
    assert.equal(calls[0].body.messages[0].content[0].cache_control, undefined);
    assert.deepEqual(calls[0].body.cache_control, cacheMode === 'auto' ? { type: 'ephemeral', ttl: '5m' } : undefined);
  }
});

const geminiReply = {
  modelVersion: 'gemini-3.6-flash',
  candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'hidden' }, { text: 'CODE' }] } }],
  usageMetadata: { promptTokenCount: 20500, cachedContentTokenCount: 20000, candidatesTokenCount: 5, thoughtsTokenCount: 66 },
};

test('Gemini sends the full shared text first and includes thinking in billable output', async () => {
  const { calls, fetchImpl } = recordingFetch(geminiReply);
  const client = createApiClient('gemini', { apiKey: 'test-only', model: 'gemini-3.6-flash', fetchImpl });
  const result = await client.run(prefix, task);
  const [{ url, body, headers }] = calls;
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent');
  assert.equal(headers['x-goog-api-key'], 'test-only');
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: prefix }, { text: task }] }]);
  assert.equal(result.output, 'CODE');
  assert.deepEqual(result.usage, {
    inputTokens: 20500, cachedInputTokens: 20000, cacheWriteInputTokens: 0,
    uncachedInputTokens: 500, outputTokens: 71,
  });
});

test('retains partial output and usage when the provider reaches an output cap', async () => {
  const { fetchImpl } = recordingFetch({
    ...openaiReply, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
  });
  const result = await createApiClient('openai', { apiKey: 'test-only', fetchImpl }).run(prefix, task);
  assert.equal(result.output, 'CODE');
  assert.equal(result.finishReason, 'max_output_tokens');
  assert.equal(result.complete, false);
});

test('exposes a model refusal without labelling it a completed answer', async () => {
  const { fetchImpl } = recordingFetch({
    ...openaiReply,
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'Cannot answer.' }] }],
  });
  const result = await createApiClient('openai', { apiKey: 'test-only', fetchImpl }).run(prefix, task);
  assert.equal(result.output, 'Cannot answer.');
  assert.equal(result.finishReason, 'refusal');
  assert.equal(result.complete, false);
});

test('fails fast on invalid settings, bogus model paths, and absent keys', async () => {
  assert.throws(() => settingsFor('toString'), /Unknown API provider/);
  assert.throws(() => settingsFor('gemini', { cacheMode: 'explicit' }), /automatic caching/);
  assert.throws(() => settingsFor('gemini', { model: '../models' }), /model ID/);
  assert.throws(() => settingsFor('codex', { ttl: '5m' }), /Codex manages/);
  assert.throws(() => settingsFor('openai', { model: 'gpt-5.5', cacheMode: 'explicit' }), /older than/);
  assert.throws(() => settingsFor('openai', { ttl: '1h' }), /Supported cache lifetimes/);
  assert.throws(() => settingsFor('anthropic', { cacheKey: 'valid-key' }), /only supported/);
  assert.throws(() => settingsFor('anthropic', { maxOutputTokens: -1 }), /positive integer/);
  assert.throws(() => createApiClient('openai', { apiKey: '' }), /Set OPENAI_API_KEY/);
});

test('HTTP errors omit bodies and are attempted once', async () => {
  let attempts = 0;
  const client = createApiClient('openai', {
    apiKey: 'fake',
    fetchImpl: async () => {
      attempts++;
      return new Response('Sensitive server echo', { status: 429 });
    },
  });
  await assert.rejects(client.run(prefix, task), { message: 'openai HTTP 429 for model gpt-6.2-sol.' });
  assert.equal(attempts, 1);
});

test('runBatch validates every task before the first request and preserves independent generations', async () => {
  const { calls, fetchImpl } = recordingFetch(openaiReply);
  const options = { provider: 'openai', prefix, apiKey: 'test-only', fetchImpl };
  await assert.rejects(async () => {
    for await (const _ of runBatch({ ...options, tasks: [task, '  '] })) { /* no result expected */ }
  }, /Task 2/);
  assert.equal(calls.length, 0);
  const results = [];
  for await (const result of runBatch({ ...options, tasks: [task, 'Second task'] })) results.push(result);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.input[0].content[0].text, prefix);
  assert.equal(calls[1].body.input[0].content[1].text, 'Second task');
  assert.equal(results[1].requestedModel, 'gpt-6.2-sol');
  assert.equal(results[0].estimatedCost.unit, 'USD');
});
