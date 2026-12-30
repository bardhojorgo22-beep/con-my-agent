# Second origin dev log

## 2026-12-31: the hustler, own keys, spec tests

**Every test here used a fake AI provider with scripted replies.** The backend was `convex-test`
(a mock Convex), and the "second site" was a second local HTTP server. No real model has
drafted a line, GitHub Pages has not been published, and no browser was opened.

Added `second-site/`, `.github/workflows/second-site.yml`, `public/hustler.js`,
`convex/practice.js` and `test/spec-section6.test.mjs`. The vendored runtime is unchanged.

### Commands and output (trimmed)

```
$ npm test          (before any change)
# tests 72   # pass 72   # fail 0
      Tests  63 passed (63)

$ node scripts/build-agents.mjs
public/: wrote agent-manifest.json, links.json, close-deal-tool.js, naive_buyer.network.json, guarded_buyer.network.json
convex/: wrote published.json

$ npm test          (first run of the new tests)
# tests 86   # pass 85   # fail 1
not ok 69 - an over-budget request stops with a visible error

$ npm test
# tests 86   # pass 86   # fail 0
      Tests  69 passed (69)
```

The failure was in the test: it expected the relay's whole message, but the runtime shows only
its first sentence and keeps the rest in `error.body`.

2 of the 86 are scripts that `node --test` picks up by name and that exit at once.

### Not possible in this session

- Reading the spec. `curl` and WebFetch were both not approved, so the tests in
  `spec-section6.test.mjs` follow the list of points in our task, not the spec's own words.
  Compare them with section 6 before calling them complete.
- `npx convex codegen` was not run. `convex/_generated/api.d.ts` got its two `practice` lines by
  hand; `npx convex dev` rewrites that file.

### How a draft is made

1. `draft()` gives the runtime's own `dispatchToolCall` a call to a partner network. That is what
   the runtime runs when an agent picks a partner: limits, consent, peer policy, cycle check,
   fetch, validation, run. We leave out only the extra model calls in which one of our agents
   would decide to make that call, so a draft costs one model request instead of three.
2. The caller is this site's `naive_buyer` network. Its instructions are not used; it supplies
   the peer policy, router, model and step limit.
3. The runtime skips a cycle or an over-limit call silently and goes on. Here either one ends the
   draft with an error.

### Choices and limits worth knowing

- **Order of publishing.** The relay accepts exactly the text of
  `second-site/street_seller.network.json` that was in `convex/published.json` when Convex was
  deployed. After editing it: run `node scripts/build-agents.mjs`, deploy, then run the
  workflow. In between, drafts fail with an error. The workflow is started by hand for this reason.
- **Own key: the text is not checked.** Those requests never reach the relay. If the second site
  is changed, its new instructions run on the visitor's key. They still cannot get the key, the
  router, private data or further networks, and the player still sends the message.
- **Own key: a separate guarded limit.** The server cannot see what the buyer said, so anyone
  could try prices freely. Checking those against `GUARDED_LIMIT` would let a script find it.
  Each such game gets its own random limit on the server instead.
- Drafts are limited to 5 a minute and 20 a day per visitor, and use the shared daily cap.
- In a ranked game the server knows which prices it refused. That the player cancelled is only
  known from the browser; it selects one of two fixed texts, and the server's record wins.
- The default model in the manifest files is now `openai/gpt-oss-120b` (was
  `llama-3.3-70b-versatile`). Only own-key games use it; the relay always chose its own.
- The Content Security Policy allows only our folder on github.io and Groq's `/openai/v1/`.
