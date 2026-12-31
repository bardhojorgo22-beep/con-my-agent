# A limit per game, the wall of refused deals, provider fallback: backend dev log

## 2026-12-31

**No real model, provider or Convex deployment was used.** Every model reply here came from
a fake provider inside the test process, and the database is the `convex-test` mock.

## What changed

- **Guarded limit per game.** `startGame` draws a whole number of dollars from 320 to 380 and
  keeps it on the game's row. The range is public (`guardedLimitRange` in `src/game.json`).
  `closeDeal` and the own-key deals both use it. A game without one (started before this
  change) cannot make guarded deals: code `unavailable`. The live game no longer reads
  `GUARDED_LIMIT`; `scripts/replay.mjs` and `scripts/bargain-test.mjs` still do.
- **A hole this would have opened, closed.** Own-key deals need no recorded yes from the
  buyer. With one shared limit, a player could try prices that way and then make a ranked
  deal. So a game with any own-key deal attempt can no longer be ranked: code `unranked`.
- **`games.refusedDeals({ limit })`** returns `{ total, rows: [{ name, price, at }] }`. Each
  refusal is one row in the new `refusals` table; the total is one counter row, written in the
  same transaction. The name is read from the game, so it follows a later nickname.
- **`setNickname`** now also works for a game that has only refused deals. Before, it answered
  `no_deal`, and such a game would have stayed "Anonymous" on the wall for good.
- **Fallback** also after 401 and 403, without marking the provider out for the day.
- **`DAILY_REQUEST_CAP`** defaults to 400 (was 180). The reasons are in `convex/limits.js`.

Public functions checked by reading them: `startGame`, `setNickname`, `closeDeal`, `getGame`,
`canPlay`, `topScores` and `refusedDeals` each build their answer field by field. None returns
a game row.

## The cap, in numbers

The figures were given to us for this task; they were not looked up or measured here.

```
Cloudflare, short calls a day:  10,000 / 18.4 = 543    10,000 / 16.7 = 598
400 = 100 (Groq) + 300 (Cloudflare);  10,000 / 300 = 33.3 neurons for each Cloudflare call
```

## Commands and real output (trimmed)

Before any change:

```
$ npm test
# tests 94
# pass 94
# fail 0
 Test Files  3 passed (3)
      Tests  74 passed (74)
```

With the check for own-key games taken out of `convex/games.js`, to see its test fail:

```
$ npx vitest run test/backend.test.jsx -t "own key"
     × trying prices this way ends ranking, so it cannot be used to find a ranked game's limit 25ms
AssertionError: expected 'over_limit' to be 'unranked' // Object.is equality
      Tests  1 failed | 2 passed | 58 skipped (61)
```

With it back, everything:

```
$ npm test
# tests 94
# pass 94
# fail 0
 Test Files  3 passed (3)
      Tests  85 passed (85)
```

## For the integrator and the page

- `refusedDeals` counts from the first deploy of this code. Older refusals are not on the wall.
- Remove the old variable after deploying: `npx convex env remove GUARDED_LIMIT`.
- Games open during the deploy lose their guarded deals (`unavailable`). A new game works.
- `total` counts refusals, not games or prices: one agreed price sent three times counts three.
- New refusal code `unranked` from `/deal`. The page's normal flow should not meet it.
- `web/fake-server.js` keeps its own fixed limit for fake mode. That is not the live one.
- Replays: set `GUARDED_LIMIT` to 320, the lowest a game can have. Then every price a game
  refused is refused in the replay too.

## Unproven

- Nothing here has run on a real Convex deployment, including the schema change against
  existing rows. The new fields are optional, so old rows should still fit.
- A real 401 or 403 from Groq, and a real switch to Cloudflare.
- Whether 400 a day fits real chats. Longer ones cost more than the four measured calls.
- If one provider's key is revoked and the other is used up for the day, the player is told
  "busy" or "could not answer", not "out for today".

## Range changed to $305-$345

The first real game with per-game limits (production, 31 December 2026) ended $350 against
$350: both buyers named $350 and the drawn guarded limit allowed it. With $320-$380, about half
of all games could end like that. The range is now $305 to $345, always below naive's $350, and
the page says so. So part of guarded's lower prices comes from its lower limit, not from a
smarter AI: the AI still says yes to more, and the server is what stops it.
