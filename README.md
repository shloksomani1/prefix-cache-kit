# Prompt Cache for Codex

Run a batch of text tasks against the same full reference material using your ChatGPT subscription. The tool keeps the reference text at the start of every prompt and reuses the same Codex thread for server-side prompt caching. Each task starts from the same empty conversation, so previous answers stay out of the next task's context.

## Verify it on your account

Install [Codex CLI](https://developers.openai.com/codex/cli) and Node.js 20 or later. Run `codex login` if you have yet to sign in with ChatGPT. From this folder, run the following command.

```sh
node prompt-cache.mjs benchmark
```

This uses two live Codex turns on your plan. It sends the exact same prompt twice and checks that both responses match the expected answer byte for byte, both input and output token counts match, and the second request reports more cached input. Exit code 2 means the comparison failed. Exit code 1 means the run encountered an error. The default model is `gpt-6.2-sol`. Use `--model` with an available Codex model if needed.

## Run your own tasks

Put your stable instructions and full reference text in a UTF-8 file called `context.txt`. In `tasks.json`, put one string per task in a JSON array like this.

```json
[
  "List the return exceptions in the reference.",
  "Write a two-sentence reply for a damaged delivery using the reference."
]
```

```sh
node prompt-cache.mjs run --prefix context.txt --tasks tasks.json
```

The tool sends the complete prefix and each task, joined by two newlines. Keep reusable material before the changing task, and use one batch for as many related tasks as practical. Each batch creates one local Codex thread and archives it when done. Codex can retain local thread records. The tool uses read-only settings and requests an empty execution environment for text work.

## Read the results

Each JSON line includes the model's final text and the provider-reported input, cached input, uncached input and output counts. For supported models, it estimates cost using published Standard-speed Codex credit rates. `allUncachedEstimatedCredits` prices the exact same tokens with all input at the regular rate. These estimates describe credit-based pricing and may differ from how your plan tracks included allowance. See [Codex pricing](https://learn.chatgpt.com/docs/pricing) and [plan usage](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan).

OpenAI decides which eligible matching input to reuse. New text, short prefixes, and expired cache entries can still be billed at the regular input rate. The model generates fresh output every time, and general answers can vary across identical requests. See [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching).

This runs through the locally installed Codex CLI and uses its existing ChatGPT sign-in. Regular chats at chatgpt.com are outside its scope. The tested CLI version is 0.177.1. Update Codex if the tool reports that `thread/revert` is unavailable. If your Codex executable is outside PATH, set `CODEX_BIN` to its full path.

See [the live verification results](VERIFICATION.md) for the measured token counts.

## Local tests

```sh
node --test cache.test.mjs
```
