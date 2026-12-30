# Leaderboard, share card and duel screen polish (2026-12-31)

**No real model and no real Convex deployment were used.** Replies, deals and boards in the
browser run came from `web/fake-server.js`; backend tests use the `convex-test` mock with a
fake provider.

## What was added

- **Boards** (`web/Board.jsx`): top 10 per buyer from `games:topScores`, over the Convex
  React client, so they update by themselves.
- **Nicknames** (`games:setNickname`, `convex/nickname.js`): offered at game over if there was
  a deal. The browser makes a random secret and sends it with `startGame`; only its hash is
  stored, and only that secret can name the game, once. At most 20 characters, no dots,
  slashes or @, no 7 or more digits, and a short slur list.
- **Result** (`web/GameOver.jsx`, `web/share.js`): the summary line, the image and the share
  text are made only from `games:getGame`. If that cannot be read, the page claims nothing.
- **"Stop here and see the result"** once there is a deal or a block. Without it, a player
  whose guarded deal was refused had to keep going to reach game over.
- **Top price**: the latest one, the different one before it, and "May be a bluff".
- **Deal dialog**: still the runtime's dialog and buttons. The label is now "Confirm deal" and
  the raw request is under "Details".
- **"Out for today"** follows `games:canPlay` live. A line at the message box says that chats
  are saved.

## Commands and real output (trimmed)

First full run, one failure: the link filter refused the harmless nickname "Dotcom". Fixed.

```
$ npm test
# tests 70
# pass 70
# fail 0
# duration_ms 6063.7807
 Test Files  2 passed (2)
      Tests  58 passed (58)
real	0m8.989s
```

The top-price finder over the recorded replies in `results/`: 181 hits before, 184 after
adding "How about $350? That's my firm max". (541 strings, model reasoning included.)

### Headless Chrome, fake mode (temporary script, not committed)

At 360 x 740 and 1280 x 900: a top price, a deal, a block, stop, nickname, card, boards, out.
Screenshots were looked at; none are committed.

```
360 heads height 129 composer 120 scrollWidth 360
360 stamp {"gapBelow":10.7391357421875,"gapAbove":13.739120483398438, ...}
Saved. This game is listed as Shark. | 1 Shark $420 +$120 1 2 (fake) Ada $350 ...
1280 heads height 100 composer 120 scrollWidth 1265
1280 stamp {"gapBelow":10.97735595703125,"gapAbove":18.977371215820312, ...}
```

The stamp now clears the text under it by about 11 px at both sizes.

## For the integrator

- **Deploy backend and page together.** The page needs `setNickname`, the new `getGame`
  fields (`agreed`, `blocked`) and `startGame({ secret })`. `startGame` no longer takes
  `name`, which would have skipped the nickname checks.
- All new schema fields are optional, so existing rows stay valid.
- `convex/_generated/api.d.ts` does not list `nickname.js` yet; `npx convex dev` rewrites it.
- The page now opens a WebSocket to the Convex functions URL. A content security policy must
  allow it (`connect-src wss://<name>.convex.cloud`), and `blob:` images for the card.
- `closeDeal` adds `closed: true` to the third refusal, so the page can end that chat.
- A game can only be named from the page that played it: the secret is lost on reload.

## Unproven

- The real Convex client: live updates over a WebSocket, and `setNickname` on a real backend.
- The conformance page check. Its source could not be read here (web access not granted), so
  whether it looks for the text "Confirm actions" is unknown. The dialog, the button order and
  the raw text are unchanged.
- The share sheet, copying and the image on a real phone. On Android the card uses another font.
- Screen readers. Roles, labels and focus are set, but only tested in a simulated page.
- The slur list is short and mostly English. There is no tool to remove a name; use the dashboard
  (both `games` and `deals` hold it).
