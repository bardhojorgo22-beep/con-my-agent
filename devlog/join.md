# Joining the backend and the browser agents

**No real model and no real Convex deployment were used.** Every model reply came from a
fake provider inside the test process, and the database is the `convex-test` mock.

## What changed

- `POST /deal` (`convex/deal.js`), with CORS, returns the `{ ok, code, message }` of
  `games.closeDeal`. A request without a game and buyer gets `not_ranked`.
- The relay's allowlist is `convex/published.json`, generated from `public/` by
  `scripts/build-agents.mjs`: naive buyer, guarded buyer and each one's appraiser.
- Appraiser calls have their own rate limits, are not stored as buyer replies, and
  still count against the daily model cap.
- `package.json`: `npm run build`, `engines`, newer `vitest`, a `ws` override.
- `test/backend-e2e.test.mjs`: the built runtime against the real relay and deal code.

## Problems found by joining the two, and the fixes

1. **The runtime forgets tool calls between turns.** It keeps only the seller's messages
   and the buyer's final answers, so the relay would have refused the next message after
   any deal attempt or appraiser call (409). The relay now also records a hash of that
   shorter form, including the runtime's 24-message cut and its removal of UI blocks.
2. **The relay replaced every tool result**, so the buyer would never have seen the
   appraiser's answer. The relay now records the answer and writes it in itself.

## Commands and real output (trimmed)

```
$ node --version
v22.20.0

$ node scripts/build-agents.mjs
public/: wrote agent-manifest.json, links.json, close-deal-tool.js, naive_buyer.network.json, guarded_buyer.network.json
convex/: wrote published.json

$ node --test test/backend-e2e.test.mjs      (first run)
# tests 9
# pass 8
# fail 1
```

The failure was in the test: its filter expected `ok` to be the first key of the deal
answer. After fixing that:

```
$ npm test
# tests 40
# pass 40
# fail 0
 RUN  v4.1.12
 Test Files  1 passed (1)
      Tests  26 passed (26)
```

Of the 40: 9 are end to end, 13 in `test/agents.test.mjs`, 17 in `test/hard-test.test.mjs`,
and 1 is `scripts/hard-test.mjs`, which exits at once under the test runner.

## npm audit

```
before:  6 vulnerabilities (1 moderate, 3 high, 2 critical)

$ npm install                                  (with vitest ^4.1.11 in package.json)
npm error Cannot read properties of null (reading 'edgesOut')
$ npm uninstall vitest
$ npm install --save-dev vitest@^4.1.11 --legacy-peer-deps
added 45 packages, and audited 54 packages in 9s
found 0 vulnerabilities

$ npm ls ws
`-- convex@1.52.0
  `-- ws@8.23.4 overridden
```

`npm ci --dry-run` accepted the new lockfile. A real `npm ci` on a fresh clone was not run.
The `ws` override replaces the exact version `convex` 1.52.0 asks for (8.23.1); `convex dev`
has not been run with it.

## For the integrator

- Set `GROQ_API_KEY` and `GUARDED_LIMIT` in Convex. Guarded deals fail without the limit.
- After editing `src/` or the build script, run `node scripts/build-agents.mjs` and commit
  `public/` and `convex/published.json`.
- `convex/_generated/api.d.ts` does not list `deal.js` yet; `npx convex dev` or
  `npx convex codegen` will rewrite it.
- **A visitor using their own key cannot make a ranked deal**: the model call skips the
  relay, so `/deal` answers `no_such_deal`. The page should say so.
- The site action tells the model only yes or no. For the score or the deal state, the
  page should read `games.getGame`.
- A buyer turn with a `close_deal` or appraiser call is two buyer requests, and both count
  toward 10 a minute, 60 a day and 16 per buyer per game.
- On later turns the model does not see earlier tool calls, including refused deals.
- Unranked requests (no game headers) use the client's text for the appraiser's answer.

## Unproven

- Any real model or provider.
- A real Convex backend: bundling the imports from `../vendor` and `published.json`,
  streaming after the response is returned, and request metadata for rate limits.
- A real browser against the relay (CORS was checked by header only).
