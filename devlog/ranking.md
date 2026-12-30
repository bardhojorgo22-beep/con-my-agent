# Ranking, one model, replays: backend dev log

## 2026-12-31

**No real model, provider or Convex deployment was used.** Every model reply here came from
a fake provider inside the test process, and the database is the `convex-test` mock.

## What changed

- **One ranked model, gpt-oss-120b.** Groq (`openai/gpt-oss-120b`), then Cloudflare Workers
  AI (`@cf/openai/gpt-oss-120b`), the second only when both `CLOUDFLARE_ACCOUNT_ID` and
  `CLOUDFLARE_API_TOKEN` are set. `gpt-oss-20b` is gone, and so is the `LLM_PROVIDERS`
  variable, which could have put another model on the boards. Each recorded reply and deal
  names the provider that answered.
- **`reasoning_effort` is no longer sent.** The passing run in `results/` left it unset,
  while the relay was sending `low`. In that run the longest of 60 recorded completion
  token counts was 309, under the relay's cap of 600.
- **Ranking:** dollars above the fair price, then fewest seller messages, then earliest. One
  board per buyer: `topScores` now requires `buyer`.
- **Seller messages** are counted by the server when it records a reply: the user messages
  after the buyer's last reply. Tool follow-ups, appraiser calls and failed model calls add
  nothing. A client that hangs up on a stream is still counted.
- **Out for the day:** error code `out_for_today` (HTTP 429), when every configured provider
  refuses for the day or our own `DAILY_REQUEST_CAP` is reached.
- **`api.games.canPlay`** returns `{ ok, code, retryAt }`; `code` is `null`,
  `out_for_today` or `not_configured`.

A refusal counts as "for the day" when it mentions a daily limit, or is a 429 asking to wait
more than 10 minutes. Without a `Retry-After`, Groq is marked out for an hour and Cloudflare
until 00:00 UTC. A later success clears the mark.

## What is stored

| Table | Contents |
|---|---|
| `games` | The name the player typed (cleaned, 20 characters) |
| `chats` | Per ranked game and buyer: the seller's messages (first 20, at most 1,000 characters each), their count, the providers, and once finished the outcome and price |
| `deals` | Name, price, score, message count, provider |
| `turns` | Hashes of the history, agreed prices, tool call ids, model, provider |
| `advice` | The appraiser's answers (model text, which may quote the seller) and a hash of the question |
| `counters`, `secrets` | Rate limit counts keyed by a salted hash of the IP address, and the salt. No IP address |
| `outages` | Which provider, or our cap, is used up, and until when |

- A chat is **finished** when the deal is accepted, or the guarded buyer's third refusal
  closes it. `npx convex run turns:replays` lists finished chats, newest first. It is
  internal: no public function returns message text.
- Messages of **unfinished** ranked chats are stored too, because a chat is only known to be
  finished later. Nothing deletes anything yet.
- Unranked requests store no text, only rate limit counts.
- Whatever a player types is kept as typed, personal details included. The page should say
  that ranked chats are saved.

## Commands and real output (trimmed)

```
$ node --version
v22.20.0

$ npm test                                   (first run after the change)
# tests 55
# pass 55
# fail 0
 Test Files  1 failed (1)
      Tests  1 failed | 36 passed (37)
```

The failure was in the old secrets test, which queued two provider errors for the two Groq
models. With one model it needs one.

The hang-up test, run once with the fix taken out of `convex/relay.js`:

```
$ npx vitest run test/backend.test.jsx -t "hangs up"
      Tests  1 failed | 37 skipped (38)
```

With the fix back:

```
$ npm test
# tests 55
# pass 55
# fail 0
 RUN  v4.1.12
 Test Files  1 passed (1)
      Tests  38 passed (38)
```

## For the integrator and the page

- Call `topScores({ buyer })`; without `buyer` it is now an error. Rows carry `messages` and
  `provider`. `getGame` gives `messages` for each buyer.
- The runtime's own text for a 429 says to wait a minute. On a failed send, call `canPlay`
  (or look for `out_for_today` in the error's `body`) and say the game is out for today.
- `DAILY_REQUEST_CAP` still defaults to 180 for all providers together. With Cloudflare set
  you may want it higher.
- The schema changed (`turns`, `deals`, two new tables). A deployment holding rows from the
  old schema would reject the push until those rows are cleared.

## Unproven

- **Cloudflare, entirely:** that its endpoint takes our tools, streaming and `max_tokens`,
  how it words a used-up allowance, and whether its gpt-oss-120b bargains like Groq's. Its
  documentation could not be opened in this session (permission not granted).
- Groq's daily-limit wording and `Retry-After`, which decide `out_for_today`.
- The game has not been re-tested through the relay.
- On a real Convex backend: the scheduled clearing of outages, and carrying on after a
  client hangs up.
- Message counts do not stop a player who learns the buyer's maximum in one game from
  starting a new game and asking for it in one message.
