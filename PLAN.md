# Release plan

The project helps people pay the cached-input rate for repeated prompt context while preserving the full reference. Savings claims must come from reported usage and include cache writes when the provider charges for them.

| Work | Completion evidence |
| --- | --- |
| Preserve the existing Codex workflow | Run the original CLI entry point against the signed-in ChatGPT plan and compare previous and new benchmark behavior |
| Add documented provider integrations | Test OpenAI Responses explicit and automatic caching, Claude Messages breakpoints, and Gemini implicit caching against realistic HTTP fixtures. Run live requests where credentials are available |
| Make savings measurable | Verify that input, cache reads, and cache writes reconcile for each provider. Show request and batch estimates against the same observed input and output priced with ordinary input rates |
| Keep requests repeatable | Read full UTF-8 context once, put stable content before each new task, record the model and settings, and send a new generation request for every task |
| Make the project usable | Provide a CLI, an importable Node API, a dry run, examples, and documentation with model and pricing links |
| Prepare a GitHub release | Create a clean Git history, add a cross-platform CI workflow, and test the release source and package from clean directories |
| Review real limitations | Document live versus simulated verification, eligibility, cold writes, cache expiry, model variability, and the scope of subscription usage |

The live benchmark uses two identical calls to verify cache reclassification with the same visible answer. An additional changing-task check verifies reuse of the reference across independent tasks. Tests use synthetic data. The release work includes at least one hour of implementation, research, or verification before the completion audit.
