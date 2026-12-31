// The page's Content Security Policy. convex/http.js sends it as a header and
// vite.config.js puts it in a <meta> tag, so this file has no imports.
//
// Everything the page runs is its own file. It talks to this project's Convex
// deployment and, only when the player asks for it, to two other places: the
// second site that publishes the hustler, and Groq with the player's own key.
// A third, WorkOS, is allowed only while the optional sign-in is on (allowSignIn).

// The folder of the second site (second-site/, on GitHub Pages).
export const SECOND_SITE = 'https://bardhojorgo22-beep.github.io/con-my-agent';
// Where a visitor's own key goes, and nowhere else.
export const BYOK_ROUTER = 'https://api.groq.com/openai/v1';

// What @workos-inc/authkit-js calls: `authenticate` and `sessions/logout` in this folder.
// Going to the sign-in page is a navigation, which this policy does not govern.
const SIGN_IN = 'https://api.workos.com/user_management/';

// Adds WorkOS to a policy, or to the policy in the page's <meta> tag: a browser enforces
// both, and the tag was written at build time, when nobody knew if sign-in would be on.
export const allowSignIn = (text) => text.replace(`${BYOK_ROUTER}/;`, `${BYOK_ROUTER}/ ${SIGN_IN};`);

export function contentSecurityPolicy({ siteUrl, cloudUrl }) {
  const site = new URL(siteUrl).origin;
  const cloud = new URL(cloudUrl).origin;
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:", // the icon is a data: URL, the share card a blob: URL
    // 'self' is the hosted page; the site URL is for a build served elsewhere. The
    // "/" at the end allows that folder only, not the account's other pages.
    `connect-src 'self' ${site} ${cloud} ${cloud.replace(/^http/, 'ws')} ${SECOND_SITE}/ ${BYOK_ROUTER}/`,
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types agentify-website', // the runtime's one policy
  ].join('; ');
}
