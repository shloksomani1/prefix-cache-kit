# Verification

## Live subscription benchmark

On December 14, 2026, the tool ran against a signed-in ChatGPT subscription on Windows 11 with Codex CLI 0.177.1 and GPT-6.2 Sol at Standard speed. It kept the full reference prefix in each applicable request and took counts from Codex app-server.

```sh
node prompt-cache.mjs benchmark --check-changing-task --compare-fresh --replay-attempts 2
```

The benchmark used its default three-second pace between calls in the same thread and passed on the first replay attempt. The fresh-thread control used the same prompt again in a separate tool-created thread.

| Request | Exact visible output | Total input | Cached input | Ordinary input | Output | Estimated credits |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| First | `BLUE-CACHE-41` | 21,322 | 0 | 21,322 | 9 | 1.06835 |
| Identical replay | `BLUE-CACHE-41` | 21,322 | 21,120 | 202 | 9 | 0.06515 |
| Different task | `RED-FRUIT-17` | 21,322 | 21,120 | 202 | 10 | 0.06540 |
| Fresh-thread control | `BLUE-CACHE-41` | 21,322 | 0 | 21,322 | 9 | 1.06835 |

The identical replay cost **93.9% less** at published credit rates. The three workload calls totaled **1.19890 estimated credits** against **3.20530** with every input token priced at the ordinary rate, a **62.6%** reduction. Including the extra fresh-thread control, the four-call experiment totaled **2.26725** estimated credits. The included plan allowance or account balance deduction was outside the measurement. [Raw paced run](results/codex-paced.jsonl) · [Standard Codex credit prices](https://learn.chatgpt.com/docs/pricing)

An earlier run started each replay immediately. Its first request, identical replay, and fresh control all reported zero cached tokens. The changed-task request then reported 21,120 cached input tokens and the correct answer. This observed miss is why the benchmark shows every attempt and checks real cache usage. The examples establish cache hits on this account and model. Cache availability can vary between otherwise identical runs. [Raw immediate run](results/codex-immediate.jsonl)

## Local release checks

The repository tests cover CLI input and streaming, Codex app-server protocol and cancellation, OpenAI and Claude cache annotations, provider token accounting, cost forecasts, and response handling over loopback HTTP. Node.js 22 and 24 tests ran on Windows. The installable tarball and TypeScript declarations were checked from a clean consumer directory.

The subscription path was exercised live. OpenAI Responses, Anthropic Messages, and Gemini GenerateContent were exercised with HTTP fixtures and request checks. Their paid endpoints require separate credentials, so these results do not establish live cache hit rates or actual invoices for those providers. Use the relevant provider option on `benchmark` to check an authorized API account.
