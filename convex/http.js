import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpRouter } from "convex/server";
import { allowSignIn, contentSecurityPolicy } from "../scripts/deploy-csp.mjs";
import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { getResult, postSay, postStart } from "./bots";
import { deal } from "./deal";
import { completions, preflight } from "./relay";
import { workosClientId } from "./workos";

const http = httpRouter();
http.route({ path: "/llm/v1/chat/completions", method: "POST", handler: completions });
http.route({ path: "/llm/v1/chat/completions", method: "OPTIONS", handler: preflight });
http.route({ path: "/deal", method: "POST", handler: deal });
http.route({ path: "/deal", method: "OPTIONS", handler: preflight });
http.route({ path: "/bot/start", method: "POST", handler: postStart });
http.route({ path: "/bot/say", method: "POST", handler: postSay });
http.route({ path: "/bot/game", method: "GET", handler: getResult });
http.route({ pathPrefix: "/bot/", method: "OPTIONS", handler: preflight });

// The static-hosting component cannot add headers, so the files that need one
// have their own route. It reads the same uploaded file from the component.
// `edit` may return a function that changes the text; the file then has another ETag.
function uploaded(path, extraHeaders, edit = () => null) {
  return httpAction(async (ctx, request) => {
    const asset = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, { path, spaFallback: false });
    if (!asset?.storageUrl) return new Response("Not Found", { status: 404 });

    const change = edit();
    const etag = change ? asset.etag.replace(/"$/, '-edited"') : asset.etag;
    const headers = {
      "Content-Type": asset.contentType,
      "Cache-Control": "public, max-age=0, must-revalidate",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders(),
    };
    if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });

    const file = await fetch(asset.storageUrl);
    if (!file.ok) return new Response("Storage error", { status: 500 });
    return new Response(change ? change(await file.text()) : file.body, { headers });
  });
}

// While sign-in is on, both copies of the page's policy allow WorkOS: header and <meta>.
const policyEdit = () => (workosClientId() ? allowSignIn : null);
const pageHeaders = () => {
  const policy = contentSecurityPolicy({ siteUrl: process.env.CONVEX_SITE_URL, cloudUrl: process.env.CONVEX_CLOUD_URL });
  return {
    "Content-Security-Policy": `${policyEdit()?.(policy) ?? policy}; frame-ancestors 'none'`,
    "Referrer-Policy": "no-referrer",
  };
};
const page = uploaded("/index.html", pageHeaders, policyEdit);
http.route({ path: "/", method: "GET", handler: page });
http.route({ path: "/index.html", method: "GET", handler: page });

// The agent files other sites may read, and the pages for programs.
const OPEN = ["/agent-manifest.json", "/links.json", "/naive_buyer.network.json", "/guarded_buyer.network.json", "/bots.md", "/llms.txt"];
for (const path of OPEN) {
  http.route({ path, method: "GET", handler: uploaded(path, () => ({ "Access-Control-Allow-Origin": "*" })) });
}

// Everything else: scripts, styles and the runtime. One page, so no SPA fallback.
registerStaticRoutes(http, components.staticHosting, { spaFallback: false });

export default http;
