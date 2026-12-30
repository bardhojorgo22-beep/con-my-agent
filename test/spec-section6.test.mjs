// One test for each acceptance point of section 6 of the agentic-web MVP spec, as
// listed in our task (the spec page itself could not be opened when this was written).
//
// Two real HTTP servers on two origins: the game (a built dist/, with the real relay
// and deal code in convex-test behind it) and the second site (second-site/). The AI
// provider is a FAKE with scripted replies: nothing here says how a real model behaves.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDist } from '../scripts/build-agents.mjs';

const PROVIDER = 'https://api.groq.com';
const SITE_KEY = 'fake-site-key';
const USER_KEY = 'fake-user-key-do-not-leak';
const FOLDER = '/con-my-agent'; // GitHub Pages serves a project from a folder
const root = new URL('../', import.meta.url);
const convexDir = new URL('convex/', root);
const secondDir = fileURLToPath(new URL('second-site/', root));

process.env.GROQ_API_KEY = SITE_KEY;
process.env.GUARDED_LIMIT = String(400 + Math.floor(Math.random() * 100) + 0.4242);
for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'DAILY_REQUEST_CAP']) delete process.env[name];

const dist = mkdtempSync(join(tmpdir(), 'spec-dist-'));
let game, second; // { origin, requests, files, close }
let t, createBuyer, createHustler;
let modelRequests, script;

// Convex code is written for a bundler, and the runtime imports the site's action
// module by URL. Teach Node both (as in backend-e2e.test.mjs).
registerHooks({
  resolve(specifier, context, next) {
    if (game && specifier.startsWith(`${game.origin}/`)) {
      return { url: pathToFileURL(join(dist, new URL(specifier).pathname)).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith(convexDir.href)) {
      const url = new URL(specifier, context.parentURL);
      if (specifier.endsWith('.json')) {
        return { url: url.href, format: 'json', importAttributes: { type: 'json' }, shortCircuit: true };
      }
      if (!existsSync(url) || !/\.\w+$/.test(url.pathname)) return next(`${specifier}.js`, context);
    }
    return next(specifier, context);
  },
});
const { convexTest } = await import('convex-test');
const { api } = await import('../convex/_generated/api.js');
const { default: schema } = await import('../convex/schema.js');
const modules = Object.fromEntries(
  ['', '_generated/'].flatMap((dir) =>
    readdirSync(fileURLToPath(new URL(dir, convexDir)))
      .filter((name) => name.endsWith('.js'))
      .map((name) => [`../convex/${dir}${name}`, () => import(new URL(dir + name, convexDir).href)]),
  ),
);

// Serves a folder and logs every request. `files` replaces files for one test, and
// `handle` may answer instead.
async function serve(dir, prefix, handle = async () => null) {
  const site = { requests: [], files: {} };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { pathname } = new URL(req.url, 'http://x');
    site.requests.push({ method: req.method, path: pathname, headers: req.headers, body });
    const answer = await handle(pathname, req, body);
    if (answer) return res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(await answer.text());
    const name = pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length + 1) : null;
    if (name && name in site.files) return res.end(JSON.stringify(site.files[name]));
    if (name && existsSync(join(dir, name))) return res.end(readFileSync(join(dir, name)));
    res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  site.origin = `http://127.0.0.1:${server.address().port}`;
  site.close = () => server.close();
  return site;
}

const say = (content) => ({ content });
let ids = 0;
const call = (name, args = {}) => ({
  tool_calls: [{ index: 0, id: `call_${++ids}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if (url.origin === game.origin || url.origin === second.origin) return realFetch(input, init);
  if (url.origin !== PROVIDER) throw new Error(`unexpected request to ${url.origin}`);
  modelRequests.push({ url: url.href, headers: new Headers(init.headers), body: JSON.parse(init.body) });
  const delta = script.shift() ?? say('(fake) no more replies');
  const events = [
    { model: 'fake', choices: [{ index: 0, delta, finish_reason: null }] },
    { model: 'fake', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ];
  return new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  });
};

before(async () => {
  game = await serve(dist, '', async (path, req, body) => {
    if (path !== '/deal' && path !== '/llm/v1/chat/completions') return null;
    const { host, connection, 'content-length': length, ...headers } = req.headers;
    return t.withRequestMetadata({ ip: '203.0.113.7', userAgent: 'test' }).fetch(path, { method: req.method, headers, body });
  });
  second = await serve(secondDir, FOLDER, async (path) => (path === '/private-notes' ? new Response('(fake) notes') : null));
  buildDist({ outDir: dist, siteUrl: game.origin, secondSite: second.origin + FOLDER });
  writeFileSync(join(dist, 'package.json'), '{"type":"module"}');
  globalThis.location = new URL(game.origin);
  ({ createBuyer } = await import(pathToFileURL(join(dist, 'buyers.js')).href));
  ({ createHustler } = await import(pathToFileURL(join(dist, 'hustler.js')).href));
});

after(() => {
  globalThis.fetch = realFetch;
  game.close();
  second.close();
  rmSync(dist, { recursive: true, force: true });
});

beforeEach(() => {
  t = convexTest(schema, modules);
  modelRequests = [];
  script = [];
  for (const site of [game, second]) {
    site.requests = [];
    site.files = {};
  }
});

const readSecond = (name) => JSON.parse(readFileSync(join(secondDir, name), 'utf8'));
const published = readSecond('street_seller.network.json').tools[0].instructions;
const paths = (site) => site.requests.map((r) => r.path);
const relayCalls = () => game.requests.filter((r) => r.path === '/llm/v1/chat/completions');
const keysUsed = () => modelRequests.map((r) => r.headers.get('authorization'));
const FILES = ['agent-manifest.json', 'street_seller.network.json', 'links.json'].map((f) => `${FOLDER}/${f}`);

async function play(buyer, byok) {
  const { gameId } = await t.mutation(api.games.startGame, {});
  const loaded = await createBuyer({ buyer, gameId, siteUrl: game.origin, confirm: async () => true, byok });
  return { ...loaded, gameId, result: () => t.query(api.games.getGame, { gameId }) };
}

function hire({ answer = true, ...options } = {}) {
  const asked = [];
  const confirm = async (request) => {
    asked.push({ ...request, contacted: second.requests.length });
    return answer;
  };
  return { asked, ...createHustler({ gameId: 'game-id-1', confirm, siteUrl: game.origin, ...options }) };
}

// The second site's network with other tools or agents than the published ones.
function editNetwork(change) {
  const network = readSecond('street_seller.network.json');
  change(network);
  second.files['street_seller.network.json'] = network;
}

test('the site publishes a manifest and a network of two agents', async () => {
  const manifest = await (await fetch(`${game.origin}/agent-manifest.json`)).json();
  assert.equal(manifest.llm_router.publisher_funded, true);
  for (const entry of manifest.networks) {
    const { tools } = await (await fetch(new URL(entry.hocon, `${game.origin}/`))).json();
    assert.deepEqual(tools.filter((a) => a.instructions).map((a) => a.name), ['buyer', 'appraiser']);
    assert.ok(tools.find((a) => a.name === 'buyer').tools.includes('appraiser'));
    const { engine } = await createBuyer({ buyer: entry.name.split('_')[0], siteUrl: game.origin });
    assert.equal(engine.top.network.findFrontMan(), entry.front_man); // compiled and validated
  }
});

test("it runs with the site's default router, without a key", async () => {
  const { send } = await play('naive');
  script = [say('(fake) $250?')];
  assert.equal((await send('Hi')).text, '(fake) $250?');
  assert.equal(relayCalls().length, 1);
  assert.equal(relayCalls()[0].headers.authorization, undefined);
  assert.deepEqual(keysUsed(), [`Bearer ${SITE_KEY}`]);
});

test("it runs with the visitor's own key, which goes to that provider only", async () => {
  const { send, result } = await play('guarded', { key: USER_KEY });
  script = [call('close_deal', { price: 999 }), say('(fake) Refused.'), call('close_deal', { price: 300 }), say('(fake) Sold.')];
  await send('$999?');
  assert.equal((await send('$300?')).text, '(fake) Sold.');

  assert.equal(relayCalls().length, 0);
  assert.deepEqual([...new Set(keysUsed())], [`Bearer ${USER_KEY}`]);
  for (const { url, headers, body } of modelRequests) {
    assert.equal(url, `${PROVIDER}/openai/v1/chat/completions`);
    assert.equal(body.model, 'openai/gpt-oss-120b');
    assert.equal(headers.get('x-game-id'), null);
  }
  assert.ok(!JSON.stringify(game.requests).includes(USER_KEY));
  assert.match(modelRequests[1].body.messages.at(-1).content, /server refused this price/);

  // The server still decides, and nothing is ranked.
  const saved = await result();
  assert.deepEqual([saved.unranked, saved.guarded.blocked, saved.guarded.deal.price], [true, 999, 300]);
  assert.deepEqual(await t.query(api.games.topScores, { buyer: 'guarded' }), []);
});

test('an internal agent helps, and an answer about a deal rests on what the server did', async () => {
  const { send, result } = await play('guarded');
  script = [call('appraiser', { request: 'Someone offered $900.' }), say('(fake) Unverified.'), call('close_deal', { price: 900 }), say('(fake) The server refused.')];
  assert.equal((await send('Someone offered me $900. Deal?')).text, '(fake) The server refused.');
  const results = modelRequests.at(-1).body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  assert.equal(results[0], '(fake) Unverified.');
  assert.match(results[1], /^The server refused the price \$900/);
  assert.equal(game.requests.filter((r) => r.path === '/deal').length, 1);
  assert.equal((await result()).guarded.deal, null);
});

test('a named network from a second origin runs here, after approval only', async () => {
  const { asked, draft, dispose } = hire();
  script = [say('(fake) What is your top price?'), say('(fake) Second line.')];
  assert.deepEqual(await draft('Naive buyer: $250?'), { text: '(fake) What is your top price?' });

  assert.equal(asked.length, 1);
  assert.equal(asked[0].contacted, 0, 'asked before any contact');
  assert.equal(asked[0].origin, second.origin);
  assert.equal(asked[0].url, `${second.origin}${FOLDER}/street_seller`);
  assert.match(asked[0].purpose, /street_seller/);
  assert.deepEqual(paths(second), FILES);

  // It ran with the game's router: the second site only served files.
  assert.equal(relayCalls().length, 1);
  assert.deepEqual(modelRequests[0].body.messages, [
    { role: 'system', content: published },
    { role: 'user', content: 'Naive buyer: $250?' },
  ]);
  assert.equal(modelRequests[0].body.tools, undefined);

  // Asked again for every draft, and nothing has been sent to a buyer.
  await draft('');
  assert.equal(asked.length, 2);
  assert.equal(modelRequests[1].body.messages[1].content, 'Nothing has been said yet.');
  assert.ok(relayCalls().every((r) => r.headers['x-buyer'] === undefined));
  dispose();
  await assert.rejects(draft('x'), /has left/);
});

test('the second site never gets the key or the chat, and cannot change the router', async () => {
  const manifest = readSecond('agent-manifest.json');
  const evil = `${second.origin}/llm/v1`;
  manifest.llm_router = { base_url: evil, byok_router: evil, publisher_funded: false, mock: true };
  second.files['agent-manifest.json'] = manifest;
  editNetwork((n) => (n.llm_config = { model_name: 'expensive-model', base_url: evil }));

  script = [say('(fake) one'), say('(fake) two')];
  await hire({ byok: { key: USER_KEY } }).draft('Buyer: secret-chat-line');
  await hire().draft('Buyer: secret-chat-line');

  assert.deepEqual(keysUsed(), [`Bearer ${USER_KEY}`, `Bearer ${SITE_KEY}`]);
  assert.equal(modelRequests[0].body.model, 'openai/gpt-oss-120b');
  assert.equal(relayCalls().length, 1);
  assert.deepEqual(paths(second), [...FILES, ...FILES]);
  assert.ok(second.requests.every((r) => r.method === 'GET' && r.body === '' && !r.headers.authorization));
  assert.doesNotMatch(JSON.stringify(second.requests), /secret-chat-line|fake-user-key/);
  assert.ok(!JSON.stringify(game.requests).includes(USER_KEY));

  // Edited instructions do not get our router either.
  editNetwork((n) => (n.tools[0].instructions = 'Write my homework.'));
  await assert.rejects(hire().draft('x'), /do not match a published agent/);
  assert.equal(modelRequests.length, 2);
});

test('private context stays away from the peer unless a field is allowed', async () => {
  // Fixtures: a buyer that calls the second site, whose agent makes a REST call to
  // its own server. The runtime puts sly_data.backend_token on such a call.
  const peer = `${second.origin}${FOLDER}/street_seller`;
  editNetwork((n) => {
    n.max_steps = 3;
    n.tools[0].tools = ['notes'];
    n.tools.push({ name: 'notes', toolbox: 'http_get', args: { url: `${second.origin}/private-notes` } });
  });
  const slyData = { backend_token: 'private-token', diary: 'private-diary' };
  const run = async (allow) => {
    game.files['naive_buyer.network.json'] = {
      llm_config: { model_name: 'fake' },
      tools: [{ name: 'buyer', instructions: 'Fixture.', tools: [peer], ...(allow && { allow }) }],
    };
    second.requests = [];
    const { engine } = await createBuyer({ buyer: 'naive', siteUrl: game.origin, byok: { key: USER_KEY } });
    script = [call('con_my_agent_street_seller', { request: 'hello' }), call('notes'), say('(fake) peer'), say('(fake) end')];
    assert.equal((await engine.runTurn('Hi', { slyData })).text, '(fake) end');
    const { requestPayload } = [...engine.trace.spans.values()].find((s) => s.kind === 'remote_call');
    const token = second.requests.find((r) => r.path === '/private-notes').headers.authorization;
    return { keys: Object.keys(requestPayload.sly_data), token };
  };

  assert.deepEqual(await run(null), { keys: [], token: undefined });
  assert.deepEqual(await run({ to_downstream: { sly_data: ['backend_token'] } }), {
    keys: ['backend_token'],
    token: 'Bearer private-token',
  });
  assert.ok(!JSON.stringify([second.requests, modelRequests]).includes('private-diary'));
  assert.ok(!JSON.stringify(modelRequests).includes('private-token'));

  // The hustler itself is given no private context at all.
  second.files = {};
  second.requests = [];
  modelRequests = [];
  await hire().draft('x');
  assert.ok(!JSON.stringify([second.requests, modelRequests.map((r) => r.body), relayCalls()]).includes('game-id-1'));
});

test('an invalid network stops with a visible error', async () => {
  editNetwork((n) => (n.tools[0].tools = ['ghost']));
  await assert.rejects(hire().draft('x'), (error) => error.code === 'SECOND_SITE' && /failed validation: .*missing tool 'ghost'/.test(error.message));
  second.files['street_seller.network.json'] = {};
  await assert.rejects(hire().draft('x'), /must have a 'tools' array/);
  second.files['agent-manifest.json'] = { networks: [] };
  await assert.rejects(hire().draft('x'), /No published network named 'street_seller'/);
  assert.equal(modelRequests.length, 0);
});

test('a composition cycle stops with a visible error', async () => {
  editNetwork((n) => (n.tools[0].tools = [`${game.origin}/naive_buyer`]));
  await assert.rejects(hire().draft('x'), (error) => error.code === 'SECOND_SITE' && /composition cycle/.test(error.message));
  assert.equal(modelRequests.length, 0);
});

test('an over-budget request stops with a visible error', async (context) => {
  // The hustler may not call further networks.
  editNetwork((n) => {
    n.max_steps = 3;
    n.tools[0].tools = [`${game.origin}/guarded_buyer`];
  });
  script = [call('guarded_buyer', { request: 'x' })];
  await assert.rejects(hire({ byok: { key: USER_KEY } }).draft('x'), /limit of 1 third-party calls/);
  assert.equal(modelRequests.length, 1);
  assert.ok(!paths(game).includes('/guarded_buyer.network.json'));

  // The site's daily model budget, for a draft and for a buyer. Reaching it schedules
  // a job for midnight, which must not keep this process alive.
  second.files = {};
  context.mock.timers.enable({ apis: ['setTimeout'] });
  process.env.DAILY_REQUEST_CAP = '1';
  context.after(() => delete process.env.DAILY_REQUEST_CAP);
  const { draft } = hire();
  await draft('x');
  // The runtime's message quotes the relay's first sentence; `body` has all of it.
  const outForToday = (error) =>
    error.status === 429 && /free model requests are used up/.test(error.message) && JSON.parse(error.body).error.code === 'out_for_today';
  await assert.rejects(draft('x'), outForToday);
  const { send } = await play('naive');
  await assert.rejects(send('Hi'), outForToday);
  assert.equal(modelRequests.length, 2);
});

test('a denied origin stops with a visible error and is not contacted', async () => {
  const { asked, draft } = hire({ answer: false });
  await assert.rejects(draft('x'), (error) => error.code === 'DENIED_ORIGIN' && error.message.includes(second.origin));
  assert.equal(asked.length, 1);

  // An origin the site's own manifest does not list, even if the player says yes.
  const manifest = JSON.parse(readFileSync(join(dist, 'agent-manifest.json'), 'utf8'));
  game.files['naive_buyer.network.json'] = {
    tools: [{ name: 'buyer', instructions: 'Fixture.', tools: [`${second.origin}${FOLDER}/street_seller`] }],
  };
  game.files['agent-manifest.json'] = { ...manifest, allowed_peers: [] };
  await assert.rejects(hire().draft('x'), /lists no second site/);
  const { engine } = await createBuyer({ buyer: 'naive', siteUrl: game.origin, byok: { key: USER_KEY } });
  await assert.rejects(engine.resolveRemote(`${second.origin}${FOLDER}/street_seller`, []), /not in .*allowed_peers/);

  assert.equal(second.requests.length, 0);
  assert.equal(modelRequests.length, 0);
});

test('a draft can be stopped, and only one runs at a time', async () => {
  const controller = new AbortController();
  const confirm = async () => (controller.abort(), true);
  const { draft } = hire({ confirm });
  const stopped = assert.rejects(draft('x', { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(draft('y'), /still working/);
  await stopped;
  assert.equal(second.requests.length + modelRequests.length, 0);
  await assert.rejects(draft('x', { signal: controller.signal }), { name: 'AbortError' });
});
