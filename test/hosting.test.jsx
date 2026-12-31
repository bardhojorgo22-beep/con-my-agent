// The real HTTP routes and the real static-hosting component in convex-test
// (a mock backend, not a Convex deployment). The .jsx extension keeps
// `node --test` from picking this vitest file up.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import schema from "../convex/schema";
import staticSchema from "../node_modules/@convex-dev/static-hosting/dist/component/schema.js";
import { buildDist } from "../scripts/build-agents.mjs";
import { contentSecurityPolicy } from "../scripts/deploy-csp.mjs";

const modules = import.meta.glob("../convex/**/*.js");
const staticModules = import.meta.glob("../node_modules/@convex-dev/static-hosting/dist/component/**/*.js");

const SITE = "https://test-name-1.convex.site";
const CLOUD = "https://test-name-1.convex.cloud";
const OPEN = ["/agent-manifest.json", "/links.json", "/naive_buyer.network.json", "/guarded_buyer.network.json"];
const DOCS = ["/bots.md", "/llms.txt"];
const TYPES = { md: "text/plain; charset=utf-8", txt: "text/plain; charset=utf-8", html: "text/html; charset=utf-8", json: "application/json; charset=utf-8", js: "application/javascript; charset=utf-8" };

const dist = mkdtempSync(join(tmpdir(), "hosting-dist-"));
const realFetch = globalThis.fetch;
const stored = new Map(); // storage URL -> file text
let t;

beforeAll(async () => {
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  vi.stubEnv("CONVEX_CLOUD_URL", CLOUD);
  t = convexTest(schema, modules);
  t.registerComponent("staticHosting", staticSchema, staticModules);

  // The real published files, filled in as a deploy does; a stand-in page.
  buildDist({ outDir: dist, siteUrl: SITE });
  const files = [...OPEN, "/site-actions.js", "/runtime/engine.js"].map((path) => [path, readFileSync(join(dist, path), "utf8")]);
  files.push(...DOCS.map((path) => [path, readFileSync(join(dist, path), "utf8")]));
  const tag = `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy({ siteUrl: SITE, cloudUrl: CLOUD })}">`;
  files.push(["/index.html", `<!doctype html>${tag}<title>page</title>`]);
  await t.runInComponent("staticHosting", async (ctx) => {
    for (const [path, text] of files) {
      const storageId = await ctx.storage.store(new Blob([text]));
      stored.set(await ctx.storage.getUrl(storageId), text);
      await ctx.db.insert("staticAssets", { path, storageId, contentType: TYPES[path.split(".").pop()], deploymentId: "d1" });
    }
  });
  // convex-test has no storage server.
  globalThis.fetch = async (url) => (stored.has(String(url)) ? new Response(stored.get(String(url))) : new Response("", { status: 404 }));
});

afterAll(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  rmSync(dist, { recursive: true, force: true });
});

const get = (path, init) => t.fetch(path, init);

describe("hosted files", () => {
  test("the page has a strict CSP at / and /index.html", async () => {
    for (const path of ["/", "/index.html"]) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe(TYPES.html);
      expect(await response.text()).toContain("<title>page</title>");
      const policy = response.headers.get("Content-Security-Policy");
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("script-src 'self';");
      expect(policy).toContain(
        `connect-src 'self' ${SITE} ${CLOUD} wss://test-name-1.convex.cloud ` +
          "https://bardhojorgo22-beep.github.io/con-my-agent/ https://api.groq.com/openai/v1/;",
      );
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).not.toMatch(/unsafe-|\*/);
    }
  });

  test("WorkOS is in the policy only while sign-in is on, in the header and in the page's own tag", async () => {
    const off = await get("/");
    expect(off.headers.get("Content-Security-Policy") + (await off.text())).not.toContain("workos");
    vi.stubEnv("WORKOS_CLIENT_ID", "client_01TEST");
    try {
      const on = await get("/");
      const allowed = "https://api.groq.com/openai/v1/ https://api.workos.com/user_management/;";
      expect(on.headers.get("Content-Security-Policy")).toBe(
        off.headers.get("Content-Security-Policy").replace("https://api.groq.com/openai/v1/;", allowed),
      );
      expect(await on.text()).toContain(allowed);
      // Another text, so another ETag: a browser never keeps the page of the other setting.
      const etag = on.headers.get("ETag");
      expect(etag).toMatch(/^".+"$/);
      expect(etag).not.toBe(off.headers.get("ETag"));
      expect((await get("/", { headers: { "If-None-Match": etag } })).status).toBe(304);
      expect((await get("/", { headers: { "If-None-Match": off.headers.get("ETag") } })).status).toBe(200);
    } finally {
      vi.stubEnv("WORKOS_CLIENT_ID", undefined);
    }
  });

  test("agent files can be read from any origin", async () => {
    for (const path of OPEN) {
      const response = await get(path, { headers: { Origin: "https://example.org" } });
      expect(response.status, path).toBe(200);
      expect(response.headers.get("Access-Control-Allow-Origin"), path).toBe("*");
      expect(response.headers.get("Content-Type"), path).toBe(TYPES.json);
      expect(await response.text()).toBe(readFileSync(join(dist, path), "utf8"));
    }
  });

  test("the pages for programs are open text with this site's own address", async () => {
    for (const path of DOCS) {
      const response = await get(path);
      expect([response.status, response.headers.get("Access-Control-Allow-Origin")], path).toEqual([200, "*"]);
      expect(response.headers.get("Content-Type"), path).toBe(TYPES.md);
      const text = await response.text();
      expect(text).toContain(`${SITE}/bot`);
      expect(text).not.toMatch(/__[A-Z_]+__/);
    }
    // The hosting component keeps every other path, and the bot routes are ours.
    expect((await (await get("/bot/game?gameId=x")).json()).code).toBe("unknown_game");
  });

  test("an unchanged file answers 304 with the same CORS header", async () => {
    const etag = (await get(OPEN[0])).headers.get("ETag");
    const response = await get(OPEN[0], { headers: { "If-None-Match": etag } });
    expect(response.status).toBe(304);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("the component serves the other files, and unknown paths are 404", async () => {
    for (const path of ["/site-actions.js", "/runtime/engine.js"]) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("Content-Type"), path).toBe(TYPES.js);
    }
    expect((await get("/missing.js")).status).toBe(404);
    expect((await get("/some/page")).status).toBe(404);
  });

  test("the relay and /deal keep their routes", async () => {
    for (const path of ["/llm/v1/chat/completions", "/deal"]) {
      const response = await get(path, { method: "OPTIONS" });
      expect(response.status, path).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin"), path).toBe("*");
    }
    const deal = await get("/deal", { method: "POST", body: "{}" });
    expect((await deal.json()).code).toBe("not_ranked");
  });
});
