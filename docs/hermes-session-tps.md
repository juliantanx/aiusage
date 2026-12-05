# Hermes session TPS

The Sessions table shows output tokens per API second for measured local Hermes calls. For each session, AIUsage divides the sum of measured output tokens by the sum of those calls' API durations. The duration starts before the request, includes waiting for the first token, and ends when the response completes, before tool execution. A session can have partial coverage. An em dash means no measurement is available for that row.

## Opt in

Use [the example observer](../examples/hermes-tps/observer.py) from an approved integration in your Hermes deployment. It is a Python helper for a successful API completion callback. Capture `time.monotonic()` immediately before the API request and again when the full response has arrived, before executing any tools. Call `record_success` with those two timestamps, the actual output-token count from response usage, a unique API request ID, and the Hermes session ID that AIUsage imports. Skip calls that fail or lack output usage. Use the existing integration and approval process for your deployment.

The optional NDJSON file contains only `api_request_id`, `session_id`, `api_duration` in seconds, and `usage.output_tokens`. AIUsage keeps the first valid line for each request ID and skips malformed lines and invalid measurements. Keep the file private and rotate it as needed. The server reads the current file when returning a page with local Hermes sessions.

Set `hermesTpsPath` in the local AIUsage `config.json` to the absolute NDJSON path, or override it for one launch with `aiusage serve --hermes-tps-path /absolute/path/to/hermes-tps.ndjson`. Restart the server after changing the configured path. The measurement file stays local, and synced sessions have no measured TPS.

## Synthetic preview

Run from the candidate checkout with the existing dependencies. Build core first if its build is missing, then build web and CLI.

```sh
pnpm --filter @aiusage/core build
pnpm --filter @aiusage/web build
pnpm --filter @juliantanx/aiusage build
pnpm --dir packages/cli exec tsx scripts/preview-hermes-tps.ts
```

Use an available port 3848 and open `http://127.0.0.1:3848/sessions`. The command runs the built AIUsage CLI and dashboard with a fresh synthetic home under `.local-preview/`. Select All time and clear device or tool filters if the browser has saved filters. The measured Hermes row shows `25.0` from `200 / 8`; the legacy Hermes, synced Hermes, and Claude Code rows show an em dash. Stop the preview with Ctrl+C.
