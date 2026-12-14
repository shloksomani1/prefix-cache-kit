# Prefix Cache Kit

Reuse long AI prompts with **cached input pricing** while keeping the full context. Run repeated tasks on a ChatGPT subscription through Codex, or use the OpenAI, Claude, and Gemini APIs with your own credentials.

## Measured on Codex

On a ChatGPT plan using GPT-6.2 Sol, the same prompt returned `BLUE-CACHE-41` on the first call, the replay, and in a fresh-thread control. Each used **21,322 input tokens and 9 output tokens**. The replay reused **21,120 cached input tokens** while the control reused zero, for **93.9% lower estimated credit cost** on the replay. A different question reused the same 21,120 tokens and returned the correct new answer. The three workload calls together saved an estimated **62.6%**, including the cold first call. [Verification](VERIFICATION.md) · [Codex pricing](https://learn.chatgpt.com/docs/pricing)

## Try the live benchmark

1. Install [Node.js 22 or newer](https://nodejs.org/en/download) and the [Codex CLI](https://developers.openai.com/codex/cli).
2. Sign in to Codex with `codex login`.
3. Save or clone this repository, open a terminal in it, and run the benchmark.

```sh
node prompt-cache.mjs benchmark --check-changing-task
```

The benchmark makes three live calls with that flag and two without it. It passes when the replay returns the exact expected text with the same input token count and more cache reads. Reasoning and other output tokens are counted and reported. If your account uses a different model, pass `--model` followed by its model ID.

## Run your own tasks

Put the material that stays the same in `context.txt`. Put the changing questions or instructions in a JSON array of strings in `tasks.json`. The CLI reads both as UTF-8.

```sh
node prompt-cache.mjs run --prefix context.txt --tasks tasks.json
```

Add `--dry-run` to check the input files and model settings locally. To process tasks as they arrive, pipe one JSON string per line to `stream --prefix context.txt`. The same session remains open until standard input closes.

| Provider | Sign-in or environment variable | How the stable prefix is cached |
| --- | --- | --- |
| `codex` | ChatGPT sign-in through Codex CLI | Reuses a dedicated thread's cache identity across independent turns |
| `openai` | `OPENAI_API_KEY` | OpenAI Responses explicit breakpoint on GPT-5.6 and newer, automatic caching on older models |
| `anthropic` | `ANTHROPIC_API_KEY` | Claude Messages explicit breakpoint before the changing task |
| `gemini` | `GEMINI_API_KEY` | Automatic caching through Gemini GenerateContent |

Pass `--provider openai`, `--provider anthropic`, or `--provider gemini` to switch to an API. The tool sends a fresh generation request for every task. The provider can reuse the input computation, and answer wording can vary when you repeat a prompt. [OpenAI caching](https://developers.openai.com/api/docs/guides/prompt-caching) · [Claude caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) · [Gemini caching](https://ai.google.dev/gemini-api/docs/caching)

## Estimate before sending requests

```sh
node prompt-cache.mjs plan --provider openai --prefix-tokens 12000 --task-tokens 300 --output-tokens 100 --requests 10
```

This offline plan models one cache miss and nine full prefix hits. Live output reports the provider's input, cache-read, cache-write, and output counters. The batch summary includes cold writes and compares with pricing the same observed input at the ordinary rate.

- [CLI options and Node API](GUIDE.md)
- [Live and offline verification](VERIFICATION.md)
- [Release plan](PLAN.md)
- [Contribution guide](CONTRIBUTING.md)

MIT licensed. Node.js is the only dependency for the API clients and offline commands. Codex workflows also require a recent Codex CLI.
