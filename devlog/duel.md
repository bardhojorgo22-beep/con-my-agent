# The duel screen (2026-12-31)

**No real model, no real Convex deployment and no real browser were used.** Every reply
and deal answer in these tests came from `web/fake-server.js` or a scripted test buyer.
**No screenshots were taken**: starting Chrome needed an approval this session did not
have. Nobody has looked at the layout yet, at 360 px or at 1280 px.

## What was added

- `web/game.js`: one game against both buyers, without React. `web/App.jsx`: the page.
- `web/top-price.js`: finds a price the buyer itself calls its top price, and the sentence.
- `web/review.js`: the runtime's own confirmation dialog, titled, styled, one at a time.
- `web/fake-server.js`: fake relay, deals and model, only for `npm run dev:fake` and tests.
- `vite.config.js`: bundles the page, then calls `buildDist` for the agent files.

## Commands and real output (trimmed)

```
$ node --test test/web-game.test.mjs          (first run)
# tests 13
# pass 11
# fail 2
```

One was a real bug: after a 500 from `/deal` the page said "The server refused this deal",
although the outcome was unknown. It now asks `games:getGame`. The other was a wrong guess
in the test about where Vite puts development globals. After the fixes:

```
$ npm test
# tests 68
# pass 68
# fail 0
# duration_ms 6039.4096
 Test Files  2 passed (2)
      Tests  34 passed (34)
   Duration  1.44s
```

New here: 13 in `test/web-game.test.mjs` (real runtime from a real production build, fake
server) and 8 in `test/web.test.jsx` (the page in happy-dom, which has no layout).

The top-price finder was run over the 183 different buyer replies in `results/`: 85 hits,
all read by the author and none wrong. It misses some, such as "$350. That's my firm max".

## Run it

```
npm run dev:fake                      # http://localhost:5173, "FAKE AI" banner
$env:VITE_CONVEX_SITE_URL = 'https://<name>.convex.site'
npm run build                         # dist/: page, agent files, _headers
```

In fake mode, `#limit`, `#down`, `#error` or `#bye` in a message shows that state.

## For the integrator

- The build setting is now `VITE_CONVEX_SITE_URL`, not `CONVEX_SITE_URL`. `LLM_MODEL` still
  works. With custom Convex domains also set `VITE_CONVEX_URL`.
- Used from the backend: `games:startGame` and `games:getGame` over Convex's HTTP API,
  `/llm/v1/chat/completions` and `/deal`. A game starts at the first message, not on load.
- The page depends on these: `/deal` codes `over_limit` (the stamp) and `closed`, relay
  code `not_configured`, and the words "today" or "tomorrow" (daily limit), "Start a new
  game" and "This buyer has stopped" in relay messages. A code per case would be safer.
- **Limits are tight for two buyers.** Each message is 2 model calls, and a deal attempt
  adds 1 per buyer. At 10 a minute a visitor gets about 5 messages; the default cap of
  180 a day is at most 90 messages for all visitors together.
- `#leaderboard` in `web/App.jsx` is the empty place for the leaderboard.

## Unproven

- How it looks, and whether anything scrolls sideways, on any screen.
- The conformance page check. The marks `data-agent-check="input"` and `"send"` are a
  guess at the checker's names: its source could not be read here.
- A real browser: importing the published files, the native dialog, focus and scrolling.
- `npm run build` as a command; the tests run the same Vite build through its API.
- The real relay, `startGame` over HTTP, and any real model.
