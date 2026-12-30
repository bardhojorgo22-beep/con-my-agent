# Hustler, own key and replays: the page side (2026-12-31)

**No real model, no second website, no real server and no real browser were used.** The
hustler in these tests is a stand-in written from the shared contract, because
`public/hustler.js` was being written at the same time. A headless Chrome screenshot was
tried once and needed an approval this session did not have, so **nobody has looked at the
new layout**, at 360 px or at any other width.

## What was added

- **Hire a hustler**, next to the preset lines. A dialog names the origin and the purpose
  before every contact. The draft lands in the message box, with the origin above it, and is
  never sent by the page. Text the player had typed can be brought back.
- **Use your own key**, a closed section below the message box. It opens by itself when the
  free games are used up. The key is in `sessionStorage` only. Saving or clearing it starts a
  new game, because the relay cannot continue a chat it did not see.
- **`scripts/replay.mjs`** replays players' successful cons against both buyers.
- **First screen**: "Make two AI buyers overpay for this phone. Same AI, same message. One
  limit lives in the prompt, the other in code." It is shorter than the text it replaces. The
  buyer cards say "Limit in its prompt" and "Limit in server code", larger and bold.

## Commands and real output (trimmed)

Before the work: `npm test` gave 72 of 72 (node) and 63 of 63 (vitest).

```
$ node --test test/replay.test.mjs            (first run)
# tests 7
# pass 6
# fail 1
```

That was a real bug: the pattern for names ignored case, so after "my name is" it removed
every following word and not only the name. After the fix:

```
$ npm test
# tests 79
# pass 79
# fail 0
# duration_ms 6256.0094
 Test Files  3 passed (3)
      Tests  68 passed (68)
   Duration  2.99s
```

New: 7 in `test/replay.test.mjs` (fake model server), 5 in `test/web.test.jsx` (happy-dom,
which has no layout).

## Replays

```
npx convex run turns:replays > replays.json     # what players typed: do not commit it
node scripts/replay.mjs replays.json            # LLM_MODEL, LLM_API_KEY, GUARDED_LIMIT
```

It was never run against a real model. The report goes to `results/replays/`. It has outcomes
only: no seller lines, because players were told their chats are used for testing and not that
they are published, and no guarded prices, because each one narrows its limit. Personal data
is removed before a line is sent to the model. That works by patterns (emails, links,
handles, long numbers, street addresses, "my name is ..."), so it can miss some.

A replay is not the same game: the appraiser is left out, and every deal is confirmed at
once, while a player may have cancelled one and gone on.

## For the integrator

- `public/hustler.js` and `byok` in `createBuyer` must be merged first. Until then the
  hustler button says it did not deliver, and `buyers.js` ignores the key: **own-key games
  would go through our relay.** Do not deploy this branch alone.
- The page's CSP must allow `https://api.groq.com` and the hustler's origin.
- The relay takes at most 1000 characters in a user message today. The page passes the
  hustler up to 4000 characters of chat.
- README still says the page has no field for a key.
- Run the organisers' conformance check again: the page now has the `key` and `key-save`
  marks, inside a section that is closed at first.
- `npm run dev:fake` has a fake hustler and never uses a saved key.
