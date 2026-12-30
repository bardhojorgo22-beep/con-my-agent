# Backend dev log

## 2026-12-30: relay, deals, limits, queries, tests

**Every test here used a fake provider inside vitest and a mock Convex backend (`convex-test`). No real model was called, and the code has not run on any Convex backend, local or hosted.**

Added `convex/` (`agents.js`, `providers.js`, `schema.js`, `limits.js`, `messages.js`, `turns.js`, `relay.js`, `http.js`, `games.js`) and `test/backend.test.jsx`.

### Commands and output (trimmed)

```
$ node --version
v22.20.0

$ npm install --save-dev vitest@4 convex-test @edge-runtime/vm
npm error Cannot read properties of null (reading 'edgesOut')

$ npm install --save-dev vitest@^3 convex-test @edge-runtime/vm
6 vulnerabilities (1 moderate, 3 high, 2 critical)

$ npm ls --depth=0
+-- @edge-runtime/vm@5.0.0
+-- convex-test@0.0.76
+-- convex@1.52.0
`-- vitest@3.2.7

$ npm test
# tests 18
# pass 18
# fail 0
 ✓ test/backend.test.jsx (26 tests) 241ms
 Test Files  1 passed (1)
      Tests  26 passed (26)

$ node --test
# tests 18
# pass 18
# fail 0
```

The vulnerability report was not looked into (`npm audit`).

### Not run

- `npx convex dev --once` on a local anonymous backend: the command was not approved in this session.
- Looking up current Groq model ids: web search was not permitted. The ids in `convex/providers.js` are unchecked.

After the first test run, `TextDecoderStream` was replaced with `TextDecoder` because the former is not in Convex's list of supported APIs. The mock backend had not caught it.

### How it fits together

1. `api.games.startGame({ name })` returns `{ ok, gameId, name }`.
2. The browser posts to `<CONVEX_SITE_URL>/llm/v1/chat/completions` with `X-Game-Id` and `X-Buyer`.
3. On a `close_deal` call it runs `api.games.closeDeal({ gameId, buyer, price })`, and only then sends the tool result back. The server writes the text of that result itself.
4. `api.games.getGame({ gameId })` and `api.games.topScores({ buyer, limit })` read results.

Refusals from `startGame` and `closeDeal` come back as `{ ok: false, code, message }`.

Convex environment variables: `GROQ_API_KEY`, `GUARDED_LIMIT` (guarded deals fail without it), and optionally `DAILY_REQUEST_CAP` (default 180) and `LLM_PROVIDERS` (JSON list).

Limits: per visitor 10 messages a minute and 60 a day; 16 per buyer per game; 20 new games per visitor a day and 500 in total; 3 refused guarded deals per game.

### Choices and limits worth knowing

- The published instructions and tools must match `convex/agents.js` exactly (apart from line endings and outer whitespace). The guarded buyer is not added yet, so guarded requests are rejected.
- For ranked games the whole history up to the buyer's last reply must match what the relay recorded, so user messages cannot be rewritten under a real reply either.
- A price above the wallet in `src/game.json` is not a deal.
- The server cannot reject deals above the limit without that being observable: a refusal shows the limit is below that price, and an accepted deal or leaderboard score shows it is at least that price. Each probe needs the model to call `close_deal` at that price first.
- Visitor limits are by salted IP hash, so people behind one address share them, and someone with many addresses gets more. The global cap still applies.
