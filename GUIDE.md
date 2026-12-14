# Usage and integration

## Choose reusable context

Put reference material, stable instructions, schemas, or project conventions before the changing request. Preserve the contents and their order within each batch. Keep settings such as model and reasoning mode consistent within a run. Each provider sets its own minimum prefix length, cache lifetime, and matching rules.

The CLI keeps reference text intact including whitespace. Codex receives the prefix followed by two newlines and the task. The API clients use native text content blocks. To add caching to your existing API payload while preserving its roles and structure, use the breakpoint functions below.

## CLI

| Command | Inputs | Behavior |
| --- | --- | --- |
| `run` | `--prefix FILE --tasks FILE` | Runs a JSON array of independent tasks sequentially |
| `run --dry-run` | Same as `run` | Validates locally and reports prefix size in bytes and number of planned requests |
| `stream` | `--prefix FILE` and stdin | Reads one nonempty JSON string per line, sends tasks as they arrive |
| `doctor` | Optional `--provider` | Checks Codex sign-in or API credential presence without sending task text |
| `benchmark` | Optional `--check-changing-task` and Codex-only `--compare-fresh` | Compares two identical requests, optionally adds a different task and a control in a new thread |
| `plan` | `--prefix-tokens N --requests N` | Projects token categories and cost offline |

Common options are `--provider`, `--model`, and `--price FILE`. API runs also accept `--cache-mode`, `--ttl`, and `--max-output-tokens` where supported. OpenAI GPT-5.6 and newer support `30m` or `12h`. Claude supports `5m` or `1h`. Gemini uses its automatic cache. Codex manages its own retention and output limit. For Codex, set `CODEX_BIN` to the full executable path if the CLI is outside PATH.

The OpenAI API also accepts an optional `--cache-key KEY` for grouping related requests. Use a stable opaque value scoped to the user or workspace whose cache usage you want to group. [OpenAI cache-key behavior](https://developers.openai.com/api/docs/guides/prompt-caching)

`--pace-ms N` sets a minimum gap between tasks in the same session. The benchmark defaults to 3,000 milliseconds. Regular jobs default to no added delay. `--replay-attempts N` lets the benchmark make additional billable replay calls if it misses. It stops after the first passing replay and keeps every attempt in the cost summary.

For example, pass tasks from a file like [examples/tasks.jsonl](examples/tasks.jsonl). The example context is small and demonstrates the interface. Use the benchmark to try a cache-eligible reference.

```sh
node prompt-cache.mjs stream --prefix examples/context.txt < examples/tasks.jsonl
```

```powershell
Get-Content examples/tasks.jsonl | node prompt-cache.mjs stream --prefix examples/context.txt
```

Each request writes one JSON line to stdout. The final summary appears when a nonempty batch finishes. `complete: false` indicates an incomplete provider response, such as an output cap. Earlier results remain available if a later request errors. Exit status `0` means success, `1` means an error, and `2` means the benchmark check failed or one or more generations were incomplete.

## Understand costs

- `inputTokens` is the complete reported input count. It equals `uncachedInputTokens + cachedInputTokens + cacheWriteInputTokens`.
- `outputTokens` includes provider-reported billable output, including reasoning tokens when reported as part of the output cost.
- `estimatedCost.measured` applies the published or supplied rate to each category. `noCache` applies the ordinary rate to all input and keeps the same output tokens. A negative `savings` means the estimated writes outweighed the hits.
- An unknown rate leaves the token counts available and omits the estimate. Supply a rate file for your model, billing tier, contract, or regional price. The built-in rates cover selected Standard text models. Free tiers, taxes, service settings, and subscription allowance formulas can differ from these estimates.
- Forecasts assume each projected hit covers the reusable prefix. They model writes to that prefix. Automatic caching can also write the changing task, so use live usage to measure those charges. A known minimum prefix length appears under `eligibility`. Plans below that floor project zero hits. Use `--misses N` to model more cold calls and `--task-tokens N` and `--output-tokens N` to include the rest of each request.

Custom rates are per million tokens. Use the provider's full write rate, including any premium, in `cacheWrite`.

```json
{
  "unit": "USD",
  "input": 2,
  "cacheRead": 0.1,
  "cacheWrite": 2.5,
  "output": 10
}
```

For GPT-6.2 Sol, one 30-minute write followed by one full read can save input cost over processing the same prefix twice. The higher 12-hour write price needs at least two full reads to pay off one full write at Standard short-context rates. Compare scenarios by running `plan` once for each TTL with the miss counts you expect for that TTL. The size and number of your changing tasks and generated answers also affect the total savings. [GPT-6.2 Sol rates](https://developers.openai.com/api/docs/models/gpt-6.2-sol)

See [Codex credit rates](https://learn.chatgpt.com/docs/pricing), [OpenAI API pricing](https://developers.openai.com/api/docs/pricing), [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing), and [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing).

## Node API

`runBatch` yields one result per task and closes the underlying session when finished. From a source checkout, import `./index.mjs`. If you installed the release tarball, import `prefix-cache-kit`.

```js
import { runBatch } from './index.mjs';

for await (const result of runBatch({
  provider: 'openai',
  prefix: 'Your complete stable reference goes here.',
  tasks: ['Find the rules for returns.', 'Find the rules for cancellations.'],
})) {
  console.log(result.output, result.usage);
}
```

`createPrefixSession` keeps the same prefix available for callers that receive tasks over time. Call `run(task)` sequentially and `await session.close()` in a `finally` block. Pass an `AbortSignal` to cancel a run. The CLI handles Ctrl+C and requests an interruption when a Codex turn is active. You can also supply `apiKey` and a per-request `timeoutMs` to the API client.

To preserve an existing OpenAI Responses payload and its options, mark a block in your original structure. The helper returns a copy of the modified branch. The indices are zero-based.

```js
import { withOpenAIBreakpoint, parseApiResponse } from './index.mjs';

const request = withOpenAIBreakpoint(existingResponsesRequest, {
  message: 1,
  block: 0,
  explicitOnly: true,
});
const response = await yourOpenAIClient.responses.create(request);
console.log(parseApiResponse('openai', response).usage);
```

`withAnthropicBreakpoint` supports an existing Claude message text block or a top-level system text block using `message: 'system'`. These helpers add cache metadata without inserting, removing, or reordering content.

## Credential and thread handling

API clients take credentials from the relevant environment variable or the caller's `apiKey` option. They use fixed official HTTPS endpoints, apply no automatic retry, and omit HTTP error bodies from CLI output. OpenAI requests use `store: false`. Each provider's terms and retention settings still apply.

Codex uses the installed CLI's existing ChatGPT sign-in. The tool creates its own read-only thread with an empty execution environment, resets that thread's previous turn before sending another task, and archives the thread at the end. Codex can retain local thread history. The ordinary chat interface at chatgpt.com is outside this tool's scope.
