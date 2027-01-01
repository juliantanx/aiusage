# Export Claude Code token totals by model

To compare token prices without sharing session IDs, device names or timestamps, pipe the CSV through Python 3. The full export stays in the pipe. Use a CSV reader because quoted fields can contain commas and line breaks.

Choose a complete date range in local time. This example keeps Claude Code records with an inferred Anthropic provider. Other tools can estimate counts or include cached tokens in input, so check their parsers before changing the filter.

```bash
set -o pipefail
aiusage export --format csv --from 2026-12-01 --to 2026-12-07 | python3 -c '
import csv, sys

fields = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"]
totals = {}
for row in csv.DictReader(sys.stdin):
    if row["tool"] != "claude-code" or row["provider"] != "anthropic":
        continue
    counts = totals.setdefault(row["model"], [0] * len(fields))
    for i, field in enumerate(fields):
        counts[i] += int(row[field])

if not totals:
    sys.exit("No matching Claude Code records")
out = csv.writer(sys.stdout)
out.writerow(["model", "input", "output", "cache_read", "cache_write"])
for model, counts in sorted(totals.items()):
    out.writerow([model, *counts])
' > claude-tokens.csv
```

The [Claude Code parser](../packages/core/src/parsers/claude-code.ts) already separates ordinary input from cache reads and writes. Keep the reported output as-is to avoid counting thinking tokens twice. The export omits AIUsage's estimated cost.

For an optional offline comparison, run [Reduce AI Costs](https://github.com/cheaper-inference/reduce-ai-costs) in a fresh directory with the CSV and a [local price catalog](https://github.com/cheaper-inference/reduce-ai-costs/blob/v1.4.0/skills/reduce-ai-costs/references/usage.md). Use standard API traffic only. AIUsage combines cache write durations, so first verify that any writes used the five-minute rate.

```sh
reduce-ai-costs --usage claude-tokens.csv --catalog catalog.json --days 7
```

Check which models the catalog covers. `--days 7` projects the seven days to 30 days at catalog rates. Without a day count, the CLI treats these aggregate totals as monthly usage. These estimates exclude subscriptions and negotiated discounts.
