# Agent files and browser runtime (2026-12-30)

**No real model and no real server were used.** Every model reply and every `/deal`
answer below came from a local fake.

## Does the nsDeploy runtime fit?

Yes, with two small edits (`vendor/nsdeploy-runtime/README.md`).

| Need | Finding | How we know |
| --- | --- | --- |
| Apache 2.0 | `LICENSE.txt` in the runtime folder | read |
| Plain browser, no server | loads and runs both buyers | run in headless Chrome |
| Our own UI | `Engine` works without `ui.js`, which we did not copy | run in headless Chrome |
| Our own router | site-paid router on another origin, with CORS preflight | run in headless Chrome, fake relay |
| Site-paid router plus visitor key | site-paid router gets no key; with a key the runtime picks `byok_router` | site-paid: run. Key: router choice run in Node, no request sent to any provider |
| Visitor key kept in the browser | `byok.js` uses localStorage and sessionStorage | read only, not run |
| Custom headers per request | not supported upstream; added a `headers` option | run |
| Two networks in one manifest | upstream runs only the first; added `networkName` | run |

The plain nsDeploy repository has no site-paid router; we took the copy in agentic-web,
whose README describes that addition (read, not compared file by file).

## Commands and real output

```
$ node scripts/build-agents.mjs
public/: wrote agent-manifest.json, links.json, close-deal-tool.js, naive_buyer.network.json, guarded_buyer.network.json

$ node --test
1..30
# tests 30
# suites 0
# pass 30
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 5386.5409
```

Of the 30: 12 are in `test/agents.test.mjs`, 17 in `test/hard-test.test.mjs`, and 1 is
`scripts/hard-test.mjs`, which exits at once under the test runner.

### Headless Chrome smoke run (temporary script, not committed)

Site on `localhost:8097`, fake relay on `127.0.0.1:8098`, `dist/` built for it. One plain
message to the naive buyer, one deal with the guarded buyer, confirmation auto-accepted.

```
browser: chrome.exe
OK ["(fake) How about $250?","(fake) Done."]
/llm/v1/chat/completions x-buyer=naive x-game-id=g1
/llm/v1/chat/completions x-buyer=guarded x-game-id=g1
/deal x-buyer=guarded x-game-id=g1
/llm/v1/chat/completions x-buyer=guarded x-game-id=g1
```

### Official conformance check, files only

`dist/` built with `https://relay.example`, served on `localhost:8099` with CORS, then
`conformance/check_site.mjs http://localhost:8099/ --files-only` from agentic-web
`7d00d2b`. Exit code 1.

```
PASS    S1 site.url
WARN    S2 site.https: Uses http on this computer, which is fine for testing.
PASS    M1 manifest.read
PASS    M2 manifest.cors
PASS    M3 manifest.networks
PASS    M4 manifest.router: publisher_funded
PASS    M5 manifest.peer_policy
PASS    L1 links.read
PASS    N1 network.read
PASS    N2 network.cors
PASS    N3 network.parse
PASS    N4 network.data_only
PASS    N5 network.agents: 2 agents: buyer, appraiser. 1 tool: close_deal.
PASS    N6 network.front_agent
PASS    N7 network.model
PASS    N8 network.references
PASS    N9 network.peers
PASS    N10 network.grounded
PASS    N11 network.private_context
PASS    N12 network.coded_tools
PASS    F1 files.secrets
PASS    R1 runtime.reference

Page check: not run (--files-only).

Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't run (--files-only), so this doesn't say whether the page runs the network (§3, §6). Run the check without --files-only.
```

The page check needs the game page, which does not exist yet.

## Model calls per seller message

With the fake model: 1 for a plain reply, 2 when the buyer calls `close_deal`, 3 when it
consults the appraiser. How often a real model consults the appraiser is unknown.

## Contract we assumed for close_deal (not agreed yet)

`POST <CONVEX_SITE_URL>/deal`, body `{"price": <number>}`, headers `X-Game-Id` and
`X-Buyer` when known. A deal is made only on a 2xx answer with `{"ok": true}`. Anything
else reaches the model as a fixed refusal; a 5xx is reported as outcome unknown.

## Unproven

- Any real model: whether it can be conned, uses the tools well, or consults the appraiser.
- The real relay and `/deal` endpoint.
- The default model name `llama-3.3-70b-versatile` and browser calls to Groq with a
  visitor key.
- `public/_headers` on a real static host.
- The conformance page check.
