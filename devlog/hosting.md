# Hosting on Convex (2026-12-31)

**Nothing was deployed. No real Convex backend, browser or model was used.** The routes
were tested with `convex-test`, a mock backend.

## What changed

- `@convex-dev/static-hosting` 0.2.2, mounted without a prefix (`convex/convex.config.js`),
  so `convex/http.js` still owns every route.
- The component cannot set extra headers. `/`, `/index.html` and the four agent JSON files
  have explicit routes that read the uploaded file from the component and add the CSP or
  `Access-Control-Allow-Origin: *`. The component's handler serves everything else.
- The same CSP is also a `<meta>` tag in the built page, which covers odd spellings of the
  path that reach the catch-all (`scripts/deploy-csp.mjs`, `vite.config.js`).
- `npm run deploy`: the component's deploy command with `scripts/deploy-build.mjs` as its
  build step, which derives the `.convex.site` URL from the production `.convex.cloud` URL.
  This also overrides a development URL in `.env.local` or the shell.
- `.gitattributes` (LF everywhere), `README.md`, `hackathon.md`.

## Commands and real output (trimmed)

```
$ npm install @convex-dev/static-hosting
found 0 vulnerabilities

$ npm test
# tests 70
# pass 70
# fail 0
 Test Files  3 passed (3)
      Tests  51 passed (51)

$ node scripts/build-agents.mjs
public/: wrote agent-manifest.json, links.json, close-deal-tool.js, naive_buyer.network.json, guarded_buyer.network.json
convex/: wrote published.json

$ git status --short          (no file under public/ or convex/published.json is listed)

$ npm audit
found 0 vulnerabilities
```

New tests: 2 in `test/hosting-build.test.mjs` (a real Vite production build through its
API) and 5 in `test/hosting.test.jsx`.

## Not run

Starting a local Convex backend, bundling with `esbuild` and `npm run build` with an
environment variable set all needed an approval this session did not have.

## For the integrator

1. Set `GROQ_API_KEY` and `GUARDED_LIMIT` on production (`npx convex env set --prod NAME`,
   value omitted), outside any recorded terminal.
2. `npm run deploy`.
3. Then check, because none of this has run for real:
   - the push bundles `convex/http.js`, which imports `../scripts/deploy-csp.mjs`;
   - `curl -sI https://<name>.convex.site/` shows the CSP;
   - `curl -sI https://<name>.convex.site/agent-manifest.json` shows the CORS header;
   - in a browser, play until a deal dialog appears, with the console open: no CSP or
     Trusted Types violation.
4. `convex/_generated/api.d.ts` will change on the first push (component types). Commit it.
5. Put the live URL and deployment URL in `hackathon.md`.

- If the page gains a Convex client or calls another host, or a library writes HTML strings
  into the page, update `scripts/deploy-csp.mjs`. The deployment's `https` and `wss`
  addresses are already allowed.
- The page does not tell players that ranked chats are saved. It should.
- `README.md` describes the page without a leaderboard; update it if one is added.
