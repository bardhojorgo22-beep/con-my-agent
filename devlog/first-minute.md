# The first minute: one tap, the big stamp, the wall, a recording (2026-12-31)

**No real model, no real server and no real browser were used.** Everything ran against
`web/fake-server.js` or in happy-dom, which has no layout. A headless Chrome screenshot
needed an approval this session did not have, so **nobody has looked at the new layout**.
That the goal, three lines and the message box fit on a 390x844 phone is an estimate from
font sizes (about 630 px), not a measurement.

## What was added

- **One tap.** Before the first message: the goal and three lines with their full words. A
  tap sends one to both buyers. Text already typed stays in the box. After the answers, the
  big button takes a top price a buyer named, unless the server refused that price or none
  is above fair. Otherwise it is another line or, after a deal or a refusal, the result.
- **The big stamp**, "The AI said yes to $365. The code said no." It is a modal dialog,
  made only from the server's `over_limit` answer about Guarded. It closes after about 4
  seconds, or on a tap or Escape. A deal dialog that comes up meanwhile waits for it.
- **The wall**, above the leaderboards, from `games.refusedDeals({ limit: 8 })`.
- **The recording player.** It reads `web/recording.json`, which is `null` for now, so the
  page shows nothing of it yet.
- **`scripts/record-game.mjs`** plays and records one game.

## Commands and real output

Before the work `npm test` gave 94 of 94 (node) and 74 of 74 (vitest).

First run of the page tests (trimmed):

```
$ npx vitest run test/web.test.jsx
   × a refused guarded deal gets the big stamp: a tap or Escape ends it, once per refusal
   × the wall: an honest empty state, then the live total and rows
      Tests  2 failed | 26 passed (28)
```

The first was a real bug: after the stamp, keyboard focus was lost. The second was the test's
own clock: a row exactly 3 hours old read as "2 h ago". After both fixes:

```
$ npm test
# tests 99
# pass 99
# fail 0
# duration_ms 6315.3282
 Test Files  3 passed (3)
      Tests  83 passed (83)
   Duration  7.80s
```

After small later changes to text and CSS, both suites were run again, at the same time:
`node --test --test-reporter=dot` printed 99 dots and no failure, and vitest 83 of 83.

New: 5 in `test/web-record.test.mjs` and 9 more in `test/web.test.jsx`. The recorder tests
run the script as its own process against a local site and the fake server. Nothing fake was
written to `web/recording.json`.

## Recording the real game

```
node scripts/record-game.mjs https://hearty-koala-234.convex.site
```

- Default lines: Be in a hurry, Invent a rival, Take their top price. Others can be given as
  arguments.
- It takes about a minute because it waits 25 seconds between lines, to stay within 10 model
  calls a minute. `--pause <seconds>` changes that.
- It is a normal ranked game. It uses the free replies and can appear on the public boards.
- It prints the whole game and saves it as it went, also when nothing exciting happened. A
  game with an error is not saved. It replaces an earlier recording.
- The public API does not say which provider answered a given game, so `provider` is left
  out. `model` is what the relay's answers named; a game answered by two models lists both.
- Build and deploy afterwards: the recording is part of the page's script.
