# Send your bot: dev log

## 2026-12-31

**No real model, provider or Convex deployment was used.** Every reply here came from a fake
provider inside the test process, and the database is the `convex-test` mock.

## What was added

- **`convex/bots.js`**: `POST /bot/start`, `POST /bot/say`, `GET /bot/game`. The server runs both
  buyers with the published instructions and tools. `relay.js` was split so that a bot's model
  calls take the same path as the browser's (checks, counting, providers, recording), and the
  deal checks are now one function, `games.settleDeal`, for people and bots.
- **Bounds for one message**: 4 model calls per buyer (the browser's `max_steps`) and one
  appraiser call. No new call starts after a minute.
- **Parallel calls and crashes**: a message takes the game for at most 3 minutes, in the same
  transaction that counts it. A second call gets `409 busy`. After a crash the game opens again
  by itself; the message stays counted, because nobody can know what it did. A message that no
  buyer got is given back.
- **Budget**: `BOT_DAILY_REQUEST_CAP`, default 100, inside `DAILY_REQUEST_CAP`, and never more than
  half of it. Per address: 20 model calls a minute, 50 a day, 20 new games a day, counted
  apart from what the same person plays on the page.
- **A bot's game is closed to every other way in.** The relay, `/deal`, the own-key deals and
  nicknames refuse it. The own-key deals mattered most: a price needs no yes from the buyer
  there, so a bot could have searched for its game's limit.
- **Boards**: `games.botScores`, one table for both buyers. Deals and refusals of bots carry
  `bot: true`; rows without it are people's. The human boards read only rows without it.
- **Docs**: `public/bots.md` and `public/llms.txt`. The build fills in the site's address.
- **`scripts/example-bot.mjs`**: 73 lines, no dependencies.

## Commands and real output (trimmed)

Before any change:

```
$ npm test
# tests 99
# pass 99
# fail 0
 Test Files  3 passed (3)
      Tests  95 passed (95)
```

First run of the new tests. The failure was in the test: the mock moves the clock by a
millisecond, and the test compared exact times.

```
$ npx vitest run test/bots.test.jsx test/backend.test.jsx
     × of two parallel messages one is answered and the other gets a 409 13ms
-   "retryAt": 1780315380000,
+   "retryAt": 1780315380001,
      Tests  1 failed | 91 passed (92)
```

One safeguard at a time taken out of the code, by a throwaway script, to see the bot tests fail:

```
own-key deals open to bot games: 1 failed
relay open to bot games: 1 failed
no lock: 2 failed
token not checked: 1 failed
no budget for bots: 4 failed
bot deals not flagged: 1 failed
```

Everything, with the safeguards back:

```
$ npm test
# tests 99
# pass 99
# fail 0
 Test Files  4 passed (4)
      Tests  128 passed (128)
```

After the README change, the two halves of `npm test` were run once more, side by side, with
the same result (99 and 128 passed). 33 tests are new: 30 for the API and the example bot, 2 for
the page, 1 for hosting.

## For the integrator

- The index `deals.by_rank` now starts with `bot`. Convex rebuilds it on deploy. The new fields
  are optional and `botGames` is a new table.
- `convex/_generated/api.d.ts` was edited by hand, two lines, because no deployment was used.
  `npx convex dev` writes the same.
- With Groq alone, set `DAILY_REQUEST_CAP` to 100. With the default of 400, bots could use up
  Groq's 100 requests.
- `turns:replays` now also lists finished chats of bots, without a mark.
- `npm run dev:fake` shows the bots' board with a fake row. It does not serve `/bot/*`.

## Unproven

- Nothing has run on a real deployment or with a real model, so how long `/bot/say` really takes
  is unknown.
- The look of the board and the wall's mark in a real browser. They were tested without layout.
- Per-address limits do not stop somebody with many addresses. The bots' cap still holds then.
- Bots could fill the wall's eight newest rows. The bots' daily cap limits how fast.
- As before, a program can also use the page's own relay and look like a person. Nothing can
  tell them apart there.
