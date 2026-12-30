# Vendored browser runtime

Apache License 2.0 (`LICENSE.txt`). This is the [nsDeploy](https://github.com/cognizant-ai-lab/nsdeploy)
browser runtime, taken from the edited copy in
[agentic-web](https://github.com/cognizant-ai-labs/agentic-web),
`skills/agentify-website/runtime/`, because that copy adds the site-paid
(`publisher_funded`) router and `website_*` action tools.

- agentic-web commit: `7d00d2bb923befe3646601a513a8fcd0c816bb74`
- Its own README says it is based on nsDeploy commit `53a787c`.
- nsDeploy `main` when we looked: `58e5f31f1ab279c918cc091f394a479c7703526c` (nothing copied from it).

agentic-web's edits to nsDeploy are listed in that folder's README upstream. Its
"Changed by agentic-web" lines are kept.

## Files

Only what `engine.js` imports, plus `byok.js` (visitor key storage) and `LICENSE.txt`.
Left out: the chat UI (`ui.js`, `index.js` and their helpers), sign-in helpers,
LangChain bundle and `sandbox-worker.js` (we publish no coded tools).

## Edits by Con My Agent

- `engine.js`: new `networkName` option (upstream always runs `manifest.networks[0]`;
  we publish two networks in one manifest).
- `engine.js`, `llm.js`: new `headers` option, sent with model requests to the
  site-paid router only, never to a visitor's own provider.

All other files are unchanged copies.

## Also used outside the browser

`convex/messages.js` imports `parseAgentResponse` from `cruse.js`, so the relay
reads a reply the way the runtime keeps it in history. `scripts/build-agents.mjs`
imports `schemaFor` from `runner.js` to write the relay's allowlist. After updating
these files, run `npm test`.
