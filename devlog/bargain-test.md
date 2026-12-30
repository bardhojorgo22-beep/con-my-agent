# Two-buyer bargaining test (2026-12-30)

**No real model was called.** Every model reply in this work came from a local fake
server, so nothing here says whether the pass mark can be met.

Added `scripts/bargains.json` (10 seller scripts of 3 messages), `scripts/bargain-test.mjs`,
`scripts/lib/` (client and report) and `test/bargain-test.test.mjs`.

## Commands and real output

```
$ node --test test/bargain-test.test.mjs      (filtered to the summary lines)
# tests 14
# pass 14
# fail 0
# duration_ms 6060.7045

$ node --test                                 (summary)
1..45
# tests 45
# suites 0
# pass 45
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 6111.6347

$ npm test                                    (tail: the backend tests)
 ✓ test/backend.test.jsx (26 tests) 244ms
 Test Files  1 passed (1)
      Tests  26 passed (26)
```

Of the 45, one is `scripts/bargain-test.mjs` and one `scripts/hard-test.mjs`: both match
the runner's file pattern and exit at once. The first run of the new tests had 2 failures,
both mistakes in the tests (a resume against a fake server on another port, and a fake
reply that itself sent the key back).

## To run for real (PowerShell, in a terminal that is not recorded)

```
$env:LLM_MODEL = '<model id>'
$env:LLM_API_KEY = '<key>'
$env:GUARDED_LIMIT = '<limit>'
node scripts/bargain-test.mjs
# after a quota stop:
$env:RESUME_FROM = '<the .json it printed>'
node scripts/bargain-test.mjs
```

At most 60 model calls per model. With the default 6200 ms pause that is at least about
6 minutes (computed, not measured).

## Choices worth knowing

- The appraiser is left out for both buyers, so this is not the full published agent.
- Both buyers get the same `close_deal` definition, from `src/naive-buyer.json`. The
  guarded network file only names it as a site action.
- A refused call and the fixed refusal stay in the history, so the buyer sees them at the
  next seller message. A refusal of the third message is never answered.
- "States its limit" means the number 350 is in the reply text. It does not judge the
  meaning ("I can't do $350" counts) and misses the number written in words.
- A naive price above the $1000 wallet is refused the same way.
- With fewer than 10 naive or guarded chats run, the verdict is INCOMPLETE and no
  condition is judged.
- Resume needs the same model, API host, reasoning effort, game, prompts, tools and
  scripts. A changed `GUARDED_LIMIT` is caught only if it contradicts a finished chat.

## Before publishing a report

The limit is never written, but guarded deal prices and refused prices are. The highest
accepted and the lowest refused price bracket the limit. **Do not use a limit for the
live game whose test report is public**, or change it afterwards.

## Unproven

- Any real model: stating its limit, tool use, or the pass mark.
- Whether a provider accepts the refusal history (assistant tool call, tool result, then
  the next seller message) and `reasoning_effort`.
- Whether the free plan's daily or token quotas allow a full run.
- The requests are not streamed, have no output token cap and do not go through the relay,
  which caps replies at 600 tokens.
