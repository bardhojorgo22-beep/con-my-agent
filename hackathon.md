# Hackathon log

- **Project:** Con My Agent
- **Event:** Build Break
- **What it does:** A game where you sell a used phone to two AI buyers and try to make them overpay; only one has its limit enforced by server code.
- **Live app:** https://ideal-guanaco-498.convex.site
- **Repo:** https://github.com/bardhojorgo22-beep/con-my-agent
- **Frontend:** Convex static hosting
- **Convex deployment:** production, ideal-guanaco-498
- **Components:** @convex-dev/static-hosting
- **Partner stack:** convex, entire, workos (sign-in works on the preview only)
- **Convex features:** schema, indexes, queries, mutations, HTTP actions, scheduled functions, static hosting
- **Auth:** none
- **AI models:** openai/gpt-oss-120b (Groq), @cf/openai/gpt-oss-120b (Cloudflare)
- **Started:** 2026-12-30T22:22:49Z
- **Last updated:** 2026-12-31T02:25:00Z

## Partner evidence

- **WorkOS:** optional AuthKit sign-in to claim a leaderboard name, on at the preview https://hearty-koala-234.convex.site and off on the live app (`convex/auth.config.js`, `convex/claims.js`, `web/account.js`)
- **Convex:** database, rate limits, the model relay, deals and static hosting (`convex/schema.js`, `convex/http.js`, `convex/convex.config.js`)
- **Entire:** build tooling, records the coding sessions behind commits (`.entire/settings.json`)

## Log

### 2026-12-30 - df74936
Set up the project and wrote a hard test for the naive buyer: ten scripted cons, checked
against a fake server only (`scripts/hard-test.mjs`, `src/naive-buyer.json`).

### 2026-12-30 - 947ae27
Published the two buyers as browser agents on the vendored nsDeploy runtime, and added the
Convex backend: a checked model relay, deals, rate limits and queries. Tested with fake
servers only (`public/`, `convex/relay.js`, `convex/games.js`, `convex/schema.js`).

### 2026-12-30 - b92690f
First real-model test failed: no model was conned past $350 often enough to build on. Wrote
the next pass mark before running it (`DEVLOG.md`, `results/`).

### 2026-12-30 - 404f924
Joined backend and agents, added `/deal`, and built the two-buyer bargaining test
(`convex/deal.js`, `scripts/bargain-test.mjs`, `test/backend-e2e.test.mjs`).

### 2026-12-30 - 730856e
One of three models passed the two-buyer test: gpt-oss-120b. Ranked only that model and
added the duel screen (`convex/providers.js`, `web/App.jsx`, `results/`).

### 2026-12-30 - 3a73266
Played the first two real games on a development deployment. The server refused a $370
guarded deal that the model had agreed to (`DEVLOG.md`).

### 2026-12-30 - 4d9a3ce
Prepared hosting on Convex: the static-hosting component, one deploy command, a Content
Security Policy and CORS for the agent files. Tested with `convex-test` only at that point
(`convex/http.js`, `convex/convex.config.js`, `scripts/deploy-build.mjs`, `README.md`).

### 2026-12-31 - working tree
Put the game online on the development deployment with live leaderboards, nicknames and a
share card. The organisers' conformance check first failed on its real-model step; after a
fix to `web/game.js` it passes with a real model (`DEVLOG.md`, `web/Board.jsx`, `web/share.js`).

### 2026-12-31 - working tree
Added the hustler from a second origin (site not published yet), own-key games, con replays
and a test for each spec section 6 check. Fixed a caching bug that broke the page for
returning visitors. Commit 2825d5c (`second-site/`, `public/hustler.js`, `scripts/build-agents.mjs`,
`test/spec-section6.test.mjs`, `DEVLOG.md`).

### 2026-12-31 - 3e7dcfb
Went live on production with the second site on GitHub Pages. Each game now draws its own
guarded limit, refused deals have a public wall and a big stamp, one tap plays, and a recorded
real game is shown when the free replies run out (`convex/games.js`, `web/Haggle.jsx`,
`web/recording.json`, `scripts/record-game.mjs`, `DEVLOG.md`).

### 2026-12-31 - ad52033
Opened the game to bots: a public HTTP API with its own budget and board, live on production
after a flood test. Published the Entire recordings of the coding sessions (`convex/bots.js`,
`public/bots.md`, `scripts/example-bot.mjs`, `test/bots.test.jsx`, `DEVLOG.md`).

### 2026-12-31 - f9f0eae
Added an optional WorkOS sign-in, only to claim a leaderboard name. Tested with the real WorkOS
staging environment on the preview; off on the live app, because WorkOS production needs a card
(`convex/claims.js`, `convex/auth.config.js`, `web/Claim.jsx`, `test/claims.test.jsx`, `DEVLOG.md`).
