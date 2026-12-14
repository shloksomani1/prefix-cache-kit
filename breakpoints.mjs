import { modernOpenAI } from './providers.mjs';

function textBlock(blocks, index, type) {
  const block = Array.isArray(blocks) && Number.isInteger(index) && index >= 0 && blocks[index];
  if (!block || block.type !== type || typeof block.text !== 'string' || !block.text.trim()) {
    throw new Error(`The breakpoint must target a nonempty ${type} block in an array.`);
  }
  return block;
}

function replaceAt(array, index, value) {
  const copy = [...array];
  copy[index] = value;
  return copy;
}

export function withOpenAIBreakpoint(request, { message, block, ttl, explicitOnly = false } = {}) {
  if (typeof request?.model !== 'string' || !modernOpenAI(request.model)) {
    throw new Error('Explicit OpenAI breakpoints require GPT-5.6 or later.');
  }
  if (ttl !== undefined && !['30m', '12h'].includes(ttl)) throw new Error('Use a 30m or 12h breakpoint TTL.');
  if (!Number.isInteger(message) || message < 0 || !Array.isArray(request.input)) {
    throw new Error('Select a message index in the request input.');
  }
  const selectedMessage = request.input[message];
  const selectedBlock = textBlock(selectedMessage?.content, block, 'input_text');
  const breakpoint = {
    ...selectedBlock.prompt_cache_breakpoint, mode: 'explicit', ...(ttl && { ttl }),
  };
  const updatedMessage = {
    ...selectedMessage,
    content: replaceAt(selectedMessage.content, block, { ...selectedBlock, prompt_cache_breakpoint: breakpoint }),
  };
  return {
    ...request,
    input: replaceAt(request.input, message, updatedMessage),
    ...(explicitOnly && { prompt_cache_options: { ...request.prompt_cache_options, mode: 'explicit' } }),
  };
}

export function withAnthropicBreakpoint(request, { message, block, ttl } = {}) {
  if (ttl !== undefined && !['5m', '1h'].includes(ttl)) throw new Error('Use a 5m or 1h breakpoint TTL.');
  const annotate = selectedBlock => ({
    ...selectedBlock,
    cache_control: { ...selectedBlock.cache_control, type: 'ephemeral', ...(ttl && { ttl }) },
  });
  if (message === 'system') {
    const selectedBlock = textBlock(request?.system, block, 'text');
    return { ...request, system: replaceAt(request.system, block, annotate(selectedBlock)) };
  }
  if (!Number.isInteger(message) || message < 0 || !Array.isArray(request?.messages)) {
    throw new Error('Select a message index or "system".');
  }
  const selectedMessage = request.messages[message];
  const selectedBlock = textBlock(selectedMessage?.content, block, 'text');
  return {
    ...request,
    messages: replaceAt(request.messages, message, {
      ...selectedMessage, content: replaceAt(selectedMessage.content, block, annotate(selectedBlock)),
    }),
  };
}
