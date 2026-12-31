# Claim a name with WorkOS: dev log

## 2026-12-31

**Neither the real WorkOS nor a Convex deployment was used.** The browser tests run the real
`@workos-inc/authkit-js` 0.20.5 against a fake WorkOS behind `fetch`. The server tests use the
`convex-test` mock, whose identities stand for tokens that Convex has already checked.

## What was added

- **`convex/workos.js`, `convex/auth.config.js`**: the one setting, `WORKOS_CLIENT_ID`. Only a
  value like `client_...` turns sign-in on. Two `customJwt` providers, as in the installed Convex docs.
- **`convex/claims.js`**: `signIn` (the client id for the page), `mine`, `claim`, `release`. The
  table `claims` has a SHA-256 of the token identifier, the name, and the name in the form that
  is compared (lower case, no spaces). "Anonymous" cannot be claimed.
- **`games.setNickname` and `/bot/start`** refuse a claimed name (`name_claimed`). The owner still
  needs the game's secret. The mark on a board is a link to the claim's record, so releasing
  the claim removes every mark and a later owner of the name inherits none.
- **`web/account.js`, `web/Claim.jsx`**: the button, the way back, release, sign out. Calls to
  Convex carry the token as a Bearer header; the live connection stays anonymous.
- **Policy**: the built page has its policy in a `<meta>` tag as well as in the header, and a
  browser enforces both. So `convex/http.js` adds `https://api.workos.com/user_management/` to
  both, with another ETag, only while sign-in is on.

## The unset variable

The installed CLI (`src/cli/lib/config.ts`) shows that the *server* checks this: it answers
`AuthConfigMissingEnvironmentVariable` when `auth.config` reads a variable that is not set. The
CLI has no switch for it. The server's code is not in the package, and fetching its public
source was not permitted in this session. So there are two safeguards:

1. The read is in a `try`/`catch`, and without a value the provider list is empty.
2. If a push is refused all the same, `npx convex env set WORKOS_CLIENT_ID off` satisfies the
   check and leaves sign-in off.

## What the package does (read in its source)

- It sends requests to `/user_management/authenticate` and `/user_management/sessions/logout` on
  `api.workos.com`. Going to the sign-in page is a navigation.
- Tokens stay in memory, except on localhost, where it keeps the refresh token in localStorage.
  A reload signs the player out of our page.
- It keeps its PKCE verifier in sessionStorage and leaves it there if the player comes back
  without a code. A test found that; we remove it.
- Licences: MIT, and MIT for the lock code inside it (SuperTokens). It has no dependencies.

## Commands and real output (trimmed)

```
$ npm install @workos-inc/authkit-js@^0.20.5 --no-fund --no-audit
added 1 package in 2s
```

The first `npm test` after the change found a field added to the page's state for nothing. The
code was changed, not the test:

```
not ok 80 - naive pays, guarded is blocked by the server, then a lower deal ends the game
    +   claimed: false,
# pass 98
# fail 1
```

First run of the new browser tests: 4 of 10 failed, because the imitated page load kept the
package's memory. With a fresh copy per page, one failed, for the verifier above:

```
AssertionError: expected 1 to be +0
    expect(sessionStorage.length).toBe(0);
      Tests  1 failed | 9 passed (10)
```

One safeguard at a time taken out of the code, by a throwaway script:

```
issuer not checked: 1 failed | 28 passed (29)
claimed name open to anybody: 2 failed | 27 passed (29)
claimed name open to bots: 1 failed | 28 passed (29)
two owners of one name: 1 failed | 28 passed (29)
capitals and spaces count: 5 failed | 24 passed (29)
account number stored unhashed: 1 failed | 28 passed (29)
marks outlive a release: 1 failed | 28 passed (29)
no catch in auth.config: 1 failed | 28 passed (29)
policy always allows WorkOS: 2 failed | 27 passed (29)
any code in the address is used: 1 failed | 9 passed (10)
```

(The last one first passed 29 of 29: that change broke the code before it did anything, so it
was redone.)

Everything. The two halves of `npm test` were run side by side, not through `npm test` itself:

```
$ node --test --test-reporter=spec
ℹ dist-CJqYGJjB.js: 18584 bytes, 6405 gzipped        (AuthKit, loaded after the button)
ℹ index-DzmqpqaE.js: 338595 bytes, 105245 gzipped    (the page)
ℹ tests 99
ℹ pass 99
ℹ fail 0

$ npx vitest run test/backend.test.jsx test/bots.test.jsx test/web.test.jsx test/hosting.test.jsx test/claims.test.jsx test/account.test.jsx
 Test Files  6 passed (6)
      Tests  152 passed (152)
```

24 tests are new: 12 for claims on the server, 10 for the page, 1 for the boards, 1 for hosting.
The build test also got new checks.

## For the integrator

- New table `claims`, and an optional field `claim` on `games` and `deals`.
- `convex/_generated/api.d.ts` was edited by hand. `npx convex dev` writes the same.
- After setting `WORKOS_CLIENT_ID`, deploy once. The page shows the button as soon as the
  variable is set, but Convex accepts the sign-in only once it has the new `auth.config`.
- WorkOS needs the redirect URI `https://<name>.convex.site/` and the CORS origin without the slash.

## Unproven

- That a push works with the variable unset, set, and `off`, and with an empty provider list.
- Everything at the real WorkOS: the sign-in page, the redirect, CORS, the code exchange, and
  whether its token has the `aud` claim that the first issuer needs (Convex's docs warn of that).
- That Convex rejects forged tokens. That is its own check, before our code runs.
- Signing out at WorkOS. The request is sent without leaving the page, and its answer cannot be read.
- The policy and the look in a real browser.
- If WorkOS changes the issuer of its tokens, the same person is another account to us.
- A game named before a claim keeps that name, without the mark, also for a deal made afterwards.
- Look-alike letters and punctuation make another name: "Shark" and "Sh-ark" are two names.
