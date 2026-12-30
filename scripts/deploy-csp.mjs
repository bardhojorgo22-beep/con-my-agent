// The page's Content Security Policy. convex/http.js sends it as a header and
// vite.config.js puts it in a <meta> tag, so this file has no imports.
//
// Everything the page runs or loads is its own file. The only other hosts it
// talks to are this project's Convex deployment. A visitor's own AI provider is
// not listed: the page has no field for a key.

export function contentSecurityPolicy({ siteUrl, cloudUrl }) {
  const site = new URL(siteUrl).origin;
  const cloud = new URL(cloudUrl).origin;
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:", // the icon is a data: URL, the share card a blob: URL
    // 'self' is the hosted page; the site URL is for a build served elsewhere.
    `connect-src 'self' ${site} ${cloud} ${cloud.replace(/^http/, 'ws')}`,
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types agentify-website', // the runtime's one policy
  ].join('; ');
}
