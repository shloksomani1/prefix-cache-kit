import { normalizeUsage } from './usage.mjs';

const providers = {
  openai: { key: 'OPENAI_API_KEY', model: 'gpt-6.2-sol' },
  anthropic: { key: 'ANTHROPIC_API_KEY', model: 'claude-sonnet-5-5' },
  gemini: { key: 'GEMINI_API_KEY', model: 'gemini-3.6-flash' },
};

export function modernOpenAI(model) {
  const [, major, minor = '0'] = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model) ?? [];
  return Number(major) >= 6 || (Number(major) === 5 && Number(minor) >= 6);
}

export function apiSettings(provider, options = {}) {
  if (!Object.hasOwn(providers, provider)) throw new Error(`Unknown API provider: ${provider}.`);
  const defaults = providers[provider];
  const model = options.model ?? defaults.model;
  if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(model)) {
    throw new Error('Provide a valid model ID.');
  }
  const modern = provider === 'openai' && modernOpenAI(model);
  const cacheMode = options.cacheMode ?? (provider === 'anthropic' || modern ? 'explicit' : 'auto');
  if (!['auto', 'explicit', 'off'].includes(cacheMode)) throw new Error('Cache mode must be auto, explicit, or off.');
  if (provider === 'gemini' && cacheMode !== 'auto') throw new Error('Gemini supports automatic caching in this tool.');
  if (provider === 'openai' && !modern && cacheMode !== 'auto') {
    throw new Error('Use auto mode for OpenAI models older than GPT-5.6.');
  }
  let ttl;
  if (modern) ttl = options.ttl ?? '30m';
  if (provider === 'anthropic') ttl = options.ttl ?? '5m';
  const invalidOpenAITtl = modern && !['30m', '12h'].includes(ttl);
  const invalidAnthropicTtl = provider === 'anthropic' && !['5m', '1h'].includes(ttl);
  if (invalidOpenAITtl || invalidAnthropicTtl || options.ttl !== undefined && (ttl === undefined || cacheMode === 'off')) {
    throw new Error('Supported cache lifetimes are 30m or 12h for OpenAI GPT-5.6+ and 5m or 1h for Anthropic.');
  }
  const maxOutputTokens = options.maxOutputTokens ?? (provider === 'anthropic' ? 4096 : undefined);
  if (maxOutputTokens !== undefined && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)) {
    throw new Error('Max output tokens must be a positive integer.');
  }
  const cacheKey = options.cacheKey;
  if (cacheKey !== undefined) {
    if (provider !== 'openai') throw new Error('A cache key is only supported by the OpenAI API client.');
    requireText(cacheKey, 'Cache key');
  }
  return Object.freeze({ provider, model, cacheMode, ttl, modern, maxOutputTokens, cacheKey, keyName: defaults.key });
}

function openaiRequest(settings, prefix, task, apiKey) {
  const context = { type: 'input_text', text: prefix };
  if (settings.cacheMode === 'explicit') context.prompt_cache_breakpoint = { mode: 'explicit' };
  const content = [context, { type: 'input_text', text: task }];
  return {
    url: 'https://api.openai.com/v1/responses',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: {
      model: settings.model,
      store: false,
      service_tier: 'default',
      ...(settings.cacheKey && { prompt_cache_key: settings.cacheKey }),
      input: settings.cacheMode === 'auto'
        ? [{ role: 'user', content: [context] }, { role: 'user', content: [content[1]] }]
        : [{ role: 'user', content }],
      ...(settings.maxOutputTokens && { max_output_tokens: settings.maxOutputTokens }),
      ...(settings.modern && {
        prompt_cache_options: settings.cacheMode === 'off'
          ? { mode: 'explicit' }
          : { mode: settings.cacheMode === 'auto' ? 'implicit' : 'explicit', ttl: settings.ttl },
      }),
    },
  };
}

function anthropicRequest(settings, prefix, task, apiKey) {
  const cacheControl = { type: 'ephemeral', ttl: settings.ttl };
  const context = { type: 'text', text: prefix };
  if (settings.cacheMode === 'explicit') context.cache_control = cacheControl;
  return {
    url: 'https://api.anthropic.com/v1/messages',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: {
      model: settings.model,
      max_tokens: settings.maxOutputTokens,
      service_tier: 'standard_only',
      messages: [{ role: 'user', content: [context, { type: 'text', text: task }] }],
      ...(settings.cacheMode === 'auto' && { cache_control: cacheControl }),
    },
  };
}

function geminiRequest(settings, prefix, task, apiKey) {
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`,
    headers: { 'x-goog-api-key': apiKey },
    body: {
      contents: [{ role: 'user', parts: [{ text: prefix }, { text: task }] }],
      generationConfig: {
        candidateCount: 1,
        ...(settings.maxOutputTokens && { maxOutputTokens: settings.maxOutputTokens }),
      },
    },
  };
}

function openaiResult(data) {
  const content = (data.output ?? []).filter(item => item.type === 'message' && item.role === 'assistant')
    .flatMap(item => item.content ?? []);
  const refused = content.some(block => block.type === 'refusal');
  const output = content.map(block => {
    if (block.type === 'output_text') return block.text;
    if (block.type === 'refusal') return block.refusal;
    return '';
  }).join('');
  return {
    output,
    finishReason: refused ? 'refusal' : data.incomplete_details?.reason ?? data.status,
    complete: data.status === 'completed' && Boolean(output) && !refused,
    model: data.model,
    serviceTier: data.service_tier,
    usage: {
      inputTokens: data.usage?.input_tokens,
      cachedInputTokens: data.usage?.input_tokens_details?.cached_tokens ?? 0,
      cacheWriteInputTokens: data.usage?.input_tokens_details?.cache_write_tokens ?? 0,
      outputTokens: data.usage?.output_tokens,
    },
  };
}

function anthropicResult(data) {
  const read = data.usage?.cache_read_input_tokens ?? 0;
  const write = data.usage?.cache_creation_input_tokens ?? 0;
  return {
    output: (data.content ?? []).filter(block => block.type === 'text').map(block => block.text).join(''),
    finishReason: data.stop_reason,
    complete: ['end_turn', 'stop_sequence'].includes(data.stop_reason),
    model: data.model,
    serviceTier: data.usage?.service_tier,
    usage: {
      inputTokens: data.usage?.input_tokens + read + write,
      cachedInputTokens: read,
      cacheWriteInputTokens: write,
      outputTokens: data.usage?.output_tokens,
    },
  };
}

function geminiResult(data) {
  const candidate = data.candidates?.[0];
  const usage = data.usageMetadata;
  return {
    output: (candidate?.content?.parts ?? [])
      .filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join(''),
    finishReason: candidate?.finishReason ?? data.promptFeedback?.blockReason,
    complete: candidate?.finishReason === 'STOP',
    model: data.modelVersion,
    serviceTier: usage?.serviceTier,
    usage: {
      inputTokens: usage?.promptTokenCount,
      cachedInputTokens: usage?.cachedContentTokenCount ?? 0,
      outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
    },
  };
}

const adapters = {
  openai: { request: openaiRequest, result: openaiResult },
  anthropic: { request: anthropicRequest, result: anthropicResult },
  gemini: { request: geminiRequest, result: geminiResult },
};

export function parseApiResponse(provider, data) {
  if (!Object.hasOwn(adapters, provider)) throw new Error(`Unknown API provider: ${provider}.`);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a provider response object.');
  const result = adapters[provider].result(data);
  return { ...result, usage: normalizeUsage(result.usage) };
}

export function requireText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be nonempty text.`);
}

export function configuredApiKey(settings, override) {
  const value = override ?? process.env[settings.keyName]
    ?? (settings.provider === 'gemini' ? process.env.GOOGLE_API_KEY : undefined);
  return typeof value === 'string' ? value.trim() : '';
}

export function createApiClient(provider, options = {}) {
  const settings = apiSettings(provider, options);
  const apiKey = configuredApiKey(settings, options.apiKey);
  if (!apiKey) throw new Error(`Set ${settings.keyName} before making live requests.`);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 180000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
    throw new Error('Request timeout must be a positive number of milliseconds, up to 2147483647.');
  }
  const adapter = adapters[provider];
  return Object.freeze({
    settings,
    async run(prefix, task, { signal } = {}) {
      requireText(prefix, 'Prefix');
      requireText(task, 'Task');
      const request = adapter.request(settings, prefix, task, apiKey);
      const timeout = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let response;
      try {
        response = await fetchImpl(request.url, {
          method: 'POST',
          body: JSON.stringify(request.body),
          headers: { 'content-type': 'application/json', ...request.headers },
          redirect: 'error',
          signal: requestSignal,
        });
      } catch (error) {
        requestSignal.throwIfAborted();
        throw new Error(`${provider} request failed before it received a response.`, { cause: error });
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`${provider} HTTP ${response.status} for model ${settings.model}.`);
      }
      let data;
      try {
        data = await response.json();
      } catch {
        requestSignal.throwIfAborted();
        throw new Error(`${provider} did not return valid JSON.`);
      }
      const result = parseApiResponse(provider, data);
      return {
        ...result,
        model: result.model ?? settings.model,
      };
    },
  });
}
