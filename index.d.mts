export type Provider = 'codex' | 'openai' | 'anthropic' | 'gemini';
export type ApiProvider = Exclude<Provider, 'codex'>;
export type CacheMode = 'auto' | 'explicit' | 'off';

export interface UsageInput {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens?: number;
  outputTokens: number;
}

export interface Usage extends Required<UsageInput> {
  uncachedInputTokens: number;
}

export interface Rate {
  unit: 'USD' | 'credits';
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export interface Cost {
  unit: Rate['unit'];
  measured: number;
  noCache: number;
  savings: number;
  savingsPercent: number | null;
}

export interface SettingsOptions {
  model?: string;
  cacheMode?: CacheMode;
  cacheKey?: string;
  ttl?: '5m' | '1h' | '30m' | '12h';
  maxOutputTokens?: number;
}

export interface Settings extends SettingsOptions {
  provider: Provider;
  model: string;
  cacheMode: CacheMode;
  modern?: boolean;
}

export interface ApiOptions extends SettingsOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface CodexOptions {
  model?: string;
  cwd?: string;
  onWarning?: (message: string) => void;
}

export interface Result {
  output: string;
  complete: boolean;
  finishReason?: string | null;
  serviceTier?: string | null;
  model?: string;
  usage: Usage;
}

export interface BatchResult extends Result {
  provider: Provider;
  requestedModel: string;
  task: number;
  estimatedCost?: Cost;
}

export interface PrefixOptions extends ApiOptions, CodexOptions {
  provider?: Provider;
  prefix: string;
  price?: Rate;
  signal?: AbortSignal;
  paceMs?: number;
}

export interface BatchOptions extends PrefixOptions {
  tasks: readonly string[];
}

export interface Scenario {
  prefixTokens: number;
  taskTokens: number;
  outputTokens: number;
  requests: number;
  misses?: number;
}

export interface ApiClient {
  settings: Readonly<Settings>;
  run(prefix: string, task: string, options?: { signal?: AbortSignal }): Promise<Result>;
}

export interface CodexSession {
  settings: Readonly<Settings>;
  run(prefix: string, task: string, options?: { signal?: AbortSignal }): Promise<Result>;
  close(): Promise<void>;
}

export interface PrefixSession {
  settings: Readonly<Settings>;
  run(task: string, options?: { signal?: AbortSignal }): Promise<BatchResult>;
  close(): Promise<void>;
}

export const PRICE_DATE: string;
export function apiSettings(provider: ApiProvider, options?: SettingsOptions): Readonly<Settings>;
export function settingsFor(provider: Provider, options?: SettingsOptions): Readonly<Settings>;
export function createApiClient(provider: ApiProvider, options?: ApiOptions): ApiClient;
export function createCodexSession(options?: CodexOptions): Promise<CodexSession>;
export function parseApiResponse(provider: ApiProvider, data: unknown): Result;
export function validateTasks(prefix: string, tasks: readonly string[]): void;
export function checkSetup(provider?: Provider, options?: ApiOptions): Promise<{
  provider: Provider; model: string; cacheMode: CacheMode; ttl?: SettingsOptions['ttl'];
  ready: boolean; remoteModelRequestsMade: 0; signIn?: string | null; keyName?: string;
}>;
export function createPrefixSession(options: PrefixOptions): Promise<PrefixSession>;
export function runBatch(options: BatchOptions): AsyncGenerator<BatchResult, void, unknown>;
export function normalizeUsage(usage: UsageInput): Usage;
export function estimateCost(usage: UsageInput, rate: Rate): Cost;
export function standardRate(settings: Settings, inputTokens: number, options?: {
  at?: Date;
  serviceTier?: string | null;
  actualModel?: string;
}): Rate | undefined;
export function combineCosts(costs: readonly (Cost | undefined)[]): Cost | undefined;
export function summarize(results: readonly (UsageInput | { usage: UsageInput })[], rate?: Rate):
  Usage & { requests: number; cacheReadPercent: number; estimatedCost?: Cost };
export function projectCost(settings: Settings, scenario: Scenario, rate?: Rate): {
  assumptions: Required<Scenario> & { hits: number; writes: number };
  eligibility: { minimumPrefixTokens: number | null; eligibleBySize: boolean | null };
  usage: UsageInput;
  estimatedCost: Cost;
};
export function withOpenAIBreakpoint<T extends { model: string; input: readonly unknown[] }>(
  request: T, options: { message: number; block: number; ttl?: '30m' | '12h'; explicitOnly?: boolean },
): Omit<T, 'prompt_cache_options'> & { prompt_cache_options?: { mode?: 'explicit' | 'implicit'; [key: string]: unknown } };
export function withAnthropicBreakpoint<T extends { messages: readonly unknown[]; system?: unknown }>(
  request: T, options: { message: number | 'system'; block: number; ttl?: '5m' | '1h' },
): T;
