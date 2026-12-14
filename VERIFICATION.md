# Live verification

Tested on December 14, 2026, using the locally signed-in ChatGPT account on Windows, Codex CLI 0.177.1, Node.js 24.24.0, and GPT-6.2 Sol at Standard speed. The tool read usage counters from Codex app-server.

## Identical prompt replay

| Request | Output | Total input | Cached input | Uncached input | Output tokens | Estimated credits |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| First | `BLUE-CACHE-41` | 21,321 | 0 | 21,321 | 9 | 1.06830 |
| Replay | `BLUE-CACHE-41` | 21,321 | 21,120 | 201 | 9 | 0.06510 |

Estimated cost for the replay was **93.9% lower** per the published GPT-6.2 Sol Standard-speed credit rates. The estimate covers input and output. The two-call verification itself used an estimated 1.13340 credits at those rates. The plan's actual balance or allowance deduction was outside this measurement. [Codex pricing](https://learn.chatgpt.com/docs/pricing)

## Shared reference with different tasks

| Task | Output | Total input | Cached input | Uncached input | Output tokens |
| --- | --- | ---: | ---: | ---: | ---: |
| Look up PLUM-27 | `BLUE-CACHE-41` | 21,324 | 17,024 | 4,300 | 9 |
| Look up MANGO-28 | `RED-FRUIT-17` | 21,324 | 21,120 | 204 | 10 |
| Look up PLUM-27 again | `BLUE-CACHE-41` | 21,324 | 21,120 | 204 | 9 |

All four local tests passed. They cover prompt preservation, rate calculation, the benchmark's pass criteria, and construction of the test prompt.
