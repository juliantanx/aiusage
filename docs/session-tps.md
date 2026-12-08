# Local session TPS

AIUsage starts collecting TPS on the first parse with a known device identity.
The cutover is stored in the local database for that device. Only eligible
requests beginning at or after cutover contribute. Usage records imported from
older logs remain visible. TPS samples are local to this database and use the
same session keys as the dashboard.

The session list and detail show total sampled output tokens divided by total
sampled model-call seconds. Both totals come from the same deduplicated requests.
Missing output usage is excluded. An explicit zero with valid timing contributes
zero tokens and its full duration. The dashboard shows one decimal, or `—` if
the session has no eligible sample.

The list and detail cells show only the number. Hovering a value shows
`Measured` for Antigravity, Kimi Code and DSH, or `Estimated from logs` for
Codex and Claude Code. The label comes from the session's tool, so an explicit
zero is labelled too; an empty cell carries no source label.

| Source | Sample and timing |
| --- | --- |
| Antigravity | Conversation SQLite generation response and its unique native step reference. First-token latency plus streaming duration. Retry usage fields are excluded. |
| Kimi Code | A matched `step.begin`/`step.end` pair on the same wire. The terminal event's own first-token latency and streaming duration are the model-call timing, so no optional `llm.request` debug marker is required; attribution and cutover come from the matched pair. The overall step duration includes other work and is excluded. The dashboard uses its existing per-wire session identity. |
| DSH | v4 session header and a successful model assistant message paired to the exact native turn and step start. Start-to-completion includes first-token wait. Compressed sessions require Node's built-in zstd support. |
| Codex | **Estimate** from timestamps of bounded model activity and the matching rollout token count. Rollout logs lack exact request timing and can omit retry events, so the estimate depends on the recorded boundaries. |
| Claude Code | **Estimate** from the timestamp of a structured `api-request` through the final usage event for the response. The first response block must link its `requestRef` to the exact request ID. Transcripts lacking those structured events, the first-block marker or final usage provide no TPS. |

Hermes continues to report ordinary usage. Its current hook can include retry
and backoff in elapsed time and can turn missing output usage into zero. Hermes
TPS is paused.

Native field layouts and the structured Claude transcript reference draw on
CC Switch v4.0.46. The [MIT notice](../packages/cli/LICENSE.cc-switch) accompanies
the CLI.
