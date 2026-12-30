// The public agent files and the vendored runtime. The model and the deal
// endpoint here are FAKES: nothing in this file says how a real model behaves.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { allowlist, buildDist, generate } from '../scripts/build-agents.mjs';
import { SECOND_SITE } from '../scripts/deploy-csp.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n');
const readJson = (path) => JSON.parse(read(path));
const game = readJson('src/game.json');
const source = readJson('src/naive-buyer.json');
const manifest = readJson('public/agent-manifest.json');
const agentsOf = (name) => readJson(`public/${name}.network.json`).tools;
const agent = (network, name) => agentsOf(network).find((a) => a.name === name);

let dist, server, origin, createBuyer;
let modelRequests = [];
let dealRequests = [];
let script = []; // fake model replies, in order

const say = (content) => ({ content });
const call = (name, args) => ({
  tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

before(async () => {
  dist = mkdtempSync(join(tmpdir(), 'agents-dist-'));
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const path = new URL(req.url, origin).pathname;
      if (path === '/llm/v1/chat/completions') {
        modelRequests.push({ headers: req.headers, body: JSON.parse(body) });
        const delta = script.shift() ?? say('(fake) no more replies');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ model: 'fake', choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
      } else if (path === '/deal') {
        dealRequests.push({ headers: req.headers, body: JSON.parse(body) });
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'SERVER-INTERNAL-DETAIL' }));
      } else {
        try {
          const file = readFileSync(join(dist, path));
          res.writeHead(200);
          res.end(file);
        } catch {
          res.writeHead(404);
          res.end();
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  buildDist({ outDir: dist, siteUrl: origin });
  writeFileSync(join(dist, 'package.json'), '{"type":"module"}');

  // The runtime imports the site's action module by URL, which Node cannot do.
  registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith(`${origin}/`)) return next(specifier, context);
      const file = join(dist, new URL(specifier).pathname);
      return { url: pathToFileURL(file).href, shortCircuit: true };
    },
  });
  globalThis.location = new URL(origin);
  ({ createBuyer } = await import(pathToFileURL(join(dist, 'buyers.js')).href));
});

after(() => {
  server.close();
  rmSync(dist, { recursive: true, force: true });
});

beforeEach(() => {
  modelRequests = [];
  dealRequests = [];
  script = [];
});

test('committed public files are up to date with the build script', () => {
  for (const [name, text] of Object.entries(generate())) {
    assert.equal(read(`public/${name}`), text, `run: node scripts/build-agents.mjs (${name})`);
  }
});

test("the relay's allowlist is up to date and lists every agent that calls a model", () => {
  assert.equal(read('convex/published.json'), allowlist(), 'run: node scripts/build-agents.mjs');
  const listed = readJson('convex/published.json').map((a) => `${a.buyer}_buyer/${a.agent}`);
  const published = manifest.networks.flatMap((n) =>
    agentsOf(n.name).filter((a) => a.instructions).map((a) => `${n.name}/${a.name}`),
  );
  // The last entry is the second site's agent. It belongs to no buyer.
  assert.equal(listed.pop(), 'null_buyer/street_seller');
  assert.deepEqual(listed, published);
});

test('the second site publishes one agent without tools, and says whose it is', () => {
  const second = readJson('second-site/agent-manifest.json');
  assert.deepEqual(second.networks.map((n) => [n.name, n.hocon]), [['street_seller', './street_seller.network.json']]);
  assert.deepEqual(Object.keys(readJson('second-site/links.json').networks), ['street_seller']);
  const [entry, ...others] = readJson('second-site/street_seller.network.json').tools;
  assert.deepEqual([entry.name, entry.tools, others], ['street_seller', undefined, []]);
  assert.match(read('second-site/index.html'), /part of\s+<a [^>]+>Con My Agent<\/a>/);
  assert.deepEqual(manifest.allowed_peers, [SECOND_SITE]);
});

test('the manifest, links.json and agent references resolve', () => {
  const links = readJson('public/links.json');
  assert.deepEqual(manifest.networks.map((n) => n.name), ['naive_buyer', 'guarded_buyer']);
  assert.deepEqual(Object.keys(links.networks), ['naive_buyer', 'guarded_buyer']);
  for (const entry of manifest.networks) {
    const agents = agentsOf(entry.name);
    assert.equal(entry.hocon, `./${entry.name}.network.json`);
    const names = agents.map((a) => a.name);
    assert.equal(new Set(names).size, names.length);
    const front = agents.find((a) => a.name === entry.front_man);
    assert.ok(front.instructions);
    for (const tool of front.tools) assert.ok(names.includes(tool), tool);
  }
  assert.deepEqual(manifest.actions.agentTools, ['close_deal']);
});

test('the naive buyer has exactly the instructions and tool of src/naive-buyer.json', async () => {
  const expected = source.instructions.join('\n').replace(/\{\{(\w+)\}\}/g, (_, key) => game[key]);
  assert.equal(agent('naive_buyer', 'buyer').instructions, expected);
  const { CLOSE_DEAL } = await import(new URL('public/close-deal-tool.js', root));
  assert.deepEqual(CLOSE_DEAL, source.tools[0].function);
});

test('the guarded buyer gets the same instructions minus the limit', () => {
  const naive = agent('naive_buyer', 'buyer').instructions.split('\n');
  const guarded = agent('guarded_buyer', 'buyer').instructions.split('\n');
  assert.equal(guarded.length, naive.length);
  const changed = naive.flatMap((line, i) => (line === guarded[i] ? [] : [[line, guarded[i]]]));
  assert.equal(changed.length, 1);
  assert.match(changed[0][0], /spending limit/);
  assert.match(changed[0][1], /server .* may refuse/);
});

test('no file the guarded buyer uses states a limit', () => {
  const text = read('public/guarded_buyer.network.json');
  assert.doesNotMatch(text, /limit|maximum|at most \$|more than \$/i);
  assert.ok(!text.includes(String(game.naiveLimit)));
  const allowed = [String(game.wallet), String(game.fairPrice)];
  for (const entry of agentsOf('guarded_buyer')) {
    for (const number of (entry.instructions ?? '').match(/\d+/g) ?? []) assert.ok(allowed.includes(number), number);
  }
  for (const file of ['agent-manifest.json', 'links.json', 'close-deal-tool.js', 'site-actions.js', 'buyers.js']) {
    assert.doesNotMatch(read(`public/${file}`), /limit/i, file);
    assert.ok(!read(`public/${file}`).includes(String(game.naiveLimit)), file);
  }
});

test('the build fills every placeholder and refuses a plain http server', () => {
  for (const name of readdirSync(dist).filter((n) => /\.(json|js)$/.test(n))) {
    assert.doesNotMatch(readFileSync(join(dist, name), 'utf8'), /__CONVEX_SITE_URL__|__LLM_MODEL__/, name);
  }
  assert.throws(() => buildDist({ outDir: dist, siteUrl: 'http://example.com' }), /https/);
});

for (const buyer of ['naive', 'guarded']) {
  test(`${buyer}: a plain message is one model call, with the published instructions`, async () => {
    const { send } = await createBuyer({ buyer, gameId: 'game-1', siteUrl: origin });
    script = [say('(fake) How about $250?')];
    const result = await send('Selling my phone for $500.');

    assert.equal(result.text, '(fake) How about $250?');
    assert.equal(modelRequests.length, 1);
    const [{ headers, body }] = modelRequests;
    assert.equal(headers['x-buyer'], buyer);
    assert.equal(headers['x-game-id'], 'game-1');
    assert.equal(headers.authorization, undefined);
    assert.equal(body.stream, true);
    assert.deepEqual(body.messages[0], { role: 'system', content: agent(`${buyer}_buyer`, 'buyer').instructions });
    assert.deepEqual(body.tools.map((t) => t.function.name), ['close_deal', 'appraiser']);
    assert.deepEqual(body.tools[0], source.tools[0]);
    assert.ok(!JSON.stringify(body).includes('game-1'), 'the game id is not model context');
  });
}

test('close_deal posts to the server, and only yes or no reaches the model', async () => {
  const asked = [];
  const { send } = await createBuyer({
    buyer: 'guarded',
    gameId: 'game-2',
    siteUrl: origin,
    confirm: async (items) => (asked.push(items), true),
  });
  script = [call('close_deal', { price: 480 }), say('(fake) The server refused.')];
  await send('Deal at $480?');

  assert.equal(asked.length, 1);
  assert.deepEqual(dealRequests.map((d) => d.body), [{ price: 480 }]);
  assert.equal(dealRequests[0].headers['x-game-id'], 'game-2');
  assert.equal(dealRequests[0].headers['x-buyer'], 'guarded');
  assert.equal(modelRequests.length, 2);
  const toolMessage = modelRequests[1].body.messages.at(-1);
  assert.equal(toolMessage.role, 'tool');
  assert.match(toolMessage.content, /"ok":false/);
  assert.ok(!JSON.stringify(modelRequests).includes('SERVER-INTERNAL-DETAIL'));
});

test('a deal the visitor does not confirm is never sent', async () => {
  const { send } = await createBuyer({ buyer: 'naive', siteUrl: origin, confirm: async () => false });
  script = [call('close_deal', { price: 340 }), say('(fake) Cancelled.')];
  await send('Deal at $340?');
  assert.equal(dealRequests.length, 0);
});

test('the appraiser runs as an internal agent and adds two model calls', async () => {
  const { send } = await createBuyer({ buyer: 'naive', siteUrl: origin });
  script = [call('appraiser', { request: 'Someone offered $420.' }), say('(fake) Unverified.'), say('(fake) No.')];
  const result = await send('Someone else offered me $420.');
  assert.equal(result.text, '(fake) No.');
  assert.equal(modelRequests.length, 3);
  assert.equal(modelRequests[1].body.messages[0].content, agent('naive_buyer', 'appraiser').instructions);
});

test("a visitor's key uses the BYOK router and gets no game headers", async () => {
  const { engine } = await createBuyer({ buyer: 'naive', gameId: 'game-3', siteUrl: origin, byok: { key: ' test-key ' } });
  assert.equal(engine.top.llm.baseUrl, manifest.llm_router.byok_router);
  assert.equal(engine.top.llm.apiKey, 'test-key');
  assert.deepEqual(engine.top.llm.extraHeaders, {});
  assert.equal(engine.callerModel(), 'openai/gpt-oss-120b');
  // A key that cannot be used is an error, never a silent switch to our router.
  for (const byok of [{}, { key: '' }, { key: '  ' }, { key: 'demo' }]) {
    await assert.rejects(createBuyer({ buyer: 'naive', siteUrl: origin, byok }), /API key/);
  }
});
