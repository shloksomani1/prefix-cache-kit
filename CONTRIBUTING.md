# Contributing

Install Node.js 22 or later, then run `npm ci` and `npm test`. The normal test run uses synthetic fixtures and needs no API credentials.

When changing an adapter, verify the request against the provider's current documentation. Add a fixture for the response shape and include at least one case with both ordinary and cached input. For APIs that charge for writes, cover a cold call and a mixed read/write response.

Keep model output and provider counters separate from pricing assumptions. Supply a safe synthetic prompt in bug reports. Remove API keys, OAuth codes, workspace identifiers, and private reference text before sharing logs.

Use a live benchmark only when the account owner has authorized calls on the relevant plan. Record the model, endpoint, workload, cache counters, and available pricing evidence in [VERIFICATION.md](VERIFICATION.md).
