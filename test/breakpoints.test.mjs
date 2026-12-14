import assert from 'node:assert/strict';
import test from 'node:test';
import { parseApiResponse, withAnthropicBreakpoint, withOpenAIBreakpoint } from '../index.mjs';

test('OpenAI SDK helper adds only cache metadata to an existing request', () => {
  const request = {
    model: 'gpt-6.2-sol',
    input: [
      { role: 'developer', type: 'message', content: [{ type: 'input_text', text: '  Shared content\r\n' }] },
      { role: 'user', content: [{ type: 'input_text', text: 'Question?' }] },
    ],
    tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object' } }],
    prompt_cache_options: { ttl: '30m', mode: 'implicit' },
    metadata: { trace_id: 'safe-example' },
  };
  const original = structuredClone(request);
  const updated = withOpenAIBreakpoint(request, { message: 0, block: 0, ttl: '12h' });
  assert.deepEqual(request, original);
  assert.deepEqual(updated.input[0].content[0].prompt_cache_breakpoint, { mode: 'explicit', ttl: '12h' });
  delete updated.input[0].content[0].prompt_cache_breakpoint;
  assert.deepEqual(updated, original);
  assert.deepEqual(withOpenAIBreakpoint(request, { message: 0, block: 0, explicitOnly: true }).prompt_cache_options,
    { ttl: '30m', mode: 'explicit' });
});

test('Claude SDK helper supports system and user blocks without restating them', () => {
  const request = {
    model: 'claude-sonnet-5-5', max_tokens: 1024,
    system: [{ type: 'text', text: ' Stable reference ' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Question?' }] }],
  };
  const system = withAnthropicBreakpoint(request, { message: 'system', block: 0, ttl: '1h' });
  assert.deepEqual(system.system[0], { type: 'text', text: ' Stable reference ', cache_control: { type: 'ephemeral', ttl: '1h' } });
  assert.equal(system.messages, request.messages);
  const user = withAnthropicBreakpoint(request, { message: 0, block: 0 });
  assert.deepEqual(user.messages[0].content[0].cache_control, { type: 'ephemeral' });
  assert.equal(request.messages[0].content[0].cache_control, undefined);
  assert.throws(() => withAnthropicBreakpoint(request, { message: 'system', block: 99 }), /nonempty text block/);
  assert.throws(() => withOpenAIBreakpoint({ model: 'gpt-5.5' }, { message: 0, block: 0 }), /GPT-5.6/);
});

test('SDK response parser measures an existing caller response without performing a request', () => {
  const result = parseApiResponse('anthropic', {
    content: [{ type: 'text', text: 'ANSWER' }], stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 20 },
  });
  assert.deepEqual(result.usage, {
    inputTokens: 200, cachedInputTokens: 0, cacheWriteInputTokens: 0, uncachedInputTokens: 200, outputTokens: 20,
  });
  assert.equal(result.output, 'ANSWER');
  assert.throws(() => parseApiResponse('gemini', null), /response object/);
});
