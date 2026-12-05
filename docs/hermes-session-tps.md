# Hermes session TPS

The Sessions table shows output tokens per API second for measured local Hermes calls. For each session, AIUsage divides the sum of measured output tokens by the sum of those calls' API durations. The duration starts before the request, includes waiting for the first token, and ends when the response completes, before tool execution. A session can have partial coverage. An em dash means no measurement is available for that row.

## Opt in

1. Run AIUsage on the machine that runs Hermes so its `.aiusage` directory exists in the user's home. Copy the [example Hermes plugin directory](../examples/hermes-tps/aiusage-hermes-tps/) into the `plugins` directory of the Hermes profile that runs the sessions. Keep the directory name `aiusage-hermes-tps` and both files together. AIUsage does not install or enable the plugin automatically.
2. Enable the plugin in that profile:

   ```sh
   hermes plugins enable aiusage-hermes-tps
   ```

   The plugin uses Hermes' `post_api_request` hook and creates `.aiusage/hermes-tps.ndjson` in the user's home after the first successful call with timing and output usage. It records only `api_request_id`, `session_id`, `api_duration` in seconds, and `usage.output_tokens`—not prompts, responses, or credentials.
3. Set `hermesTpsPath` in the local AIUsage `config.json` to the absolute path of that file, or start the dashboard with `aiusage serve --hermes-tps-path /absolute/path/to/hermes-tps.ndjson`. Restart the dashboard after changing the path.
4. Send a new message in Hermes. After the session is imported, check its row on the local **Sessions** page. Calls made before the plugin was enabled are not backfilled, even if a session later gets measurements for newer calls.

AIUsage keeps the first valid sample for each request ID. Keep the NDJSON file private and rotate it as needed. The file is not synced, so remote session rows do not have measured TPS. To stop collecting, run `hermes plugins disable aiusage-hermes-tps` in the same profile.

## Synthetic preview

Run from the candidate checkout with the existing dependencies. Build core first if its build is missing, then build web and CLI.

```sh
pnpm --filter @aiusage/core build
pnpm --filter @aiusage/web build
pnpm --filter @juliantanx/aiusage build
pnpm --dir packages/cli exec tsx scripts/preview-hermes-tps.ts
```

Use an available port 3848 and open `http://127.0.0.1:3848/sessions`. The command runs the built AIUsage CLI and dashboard with a fresh synthetic home under `.local-preview/`. Select All time and clear device or tool filters if the browser has saved filters. The measured Hermes row shows `25.0` from `200 / 8`; the legacy Hermes, synced Hermes, and Claude Code rows show an em dash. Stop the preview with Ctrl+C.
