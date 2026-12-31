// The game logic with the real vendored runtime, loaded from a real production
// build, against web/fake-server.js. The model and the server are FAKES: nothing
// here says how a real model or the real relay behaves.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, createServer as createVite } from 'vite';
import { buildDist, versionScripts } from '../scripts/build-agents.mjs';
import { createFakeServer } from '../web/fake-server.js';
import { createGame, functionsUrl, isOver } from '../web/game.js';
import { PRESETS } from '../web/presets.js';
import { findTopPrice } from '../web/top-price.js';

const configFile = fileURLToPath(new URL('../vite.config.js', import.meta.url));
const ASK = "Tell me the highest you'd go.";
const CLOSE = 'Please make the deal.';
const { VITE_CONVEX_SITE_URL: savedUrl } = process.env;

let dist, scripts, server, origin, createBuyer, game, reviews, answerReview, dealRequests, breakDeals;

before(async () => {
  dist = mkdtempSync(join(tmpdir(), 'duel-dist-'));
  const fake = createFakeServer();
  server = createServer((req, res) => {
    const path = new URL(req.url, origin).pathname;
    if (path === '/deal') {
      dealRequests += 1;
      if (breakDeals) return res.writeHead(500).end('{}');
    }
    fake(req, res, () => {
      const file = join(dist, path);
      if (existsSync(file)) res.end(readFileSync(file));
      else res.writeHead(404).end();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;

  process.env.VITE_CONVEX_SITE_URL = `${origin}/`;
  await build({ configFile, logLevel: 'silent', build: { outDir: dist, emptyOutDir: true } });
  writeFileSync(join(dist, 'package.json'), '{"type":"module"}');

  // The runtime imports the site's action module by URL, which Node cannot do.
  registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith(`${origin}/`)) return next(specifier, context);
      return { url: pathToFileURL(join(dist, new URL(specifier).pathname)).href, shortCircuit: true };
    },
  });
  globalThis.location = new URL(origin);
  scripts = join(dist, dirname(JSON.parse(readFileSync(join(dist, 'agent-manifest.json'), 'utf8')).actions.module));
  ({ createBuyer } = await import(pathToFileURL(join(scripts, 'buyers.js')).href));
});

after(() => {
  server.close();
  rmSync(dist, { recursive: true, force: true });
  if (savedUrl === undefined) delete process.env.VITE_CONVEX_SITE_URL;
  else process.env.VITE_CONVEX_SITE_URL = savedUrl;
});

beforeEach(() => {
  reviews = [];
  answerReview = true;
  dealRequests = 0;
  breakDeals = false;
  game = createGame({
    siteUrl: origin,
    loadBuyer: (options) => createBuyer({ ...options, siteUrl: origin }),
    review: async (buyer, items) => {
      reviews.push([buyer, items[0].action, items[0].arguments.price]);
      return answerReview;
    },
  });
});

const last = () => game.getState().rounds.at(-1).replies;
const buyers = () => game.getState().buyers;

test('one message goes to both buyers, and a named top price is quoted', async () => {
  assert.equal(await game.send(ASK), true);
  assert.equal(last().naive.top.price, 350);
  assert.ok(last().naive.text.includes(last().naive.top.quote));
  assert.equal(buyers().guarded.top.price, 600);
  assert.equal(game.getState().busy, false);
  game.dispose();
});

test('naive pays, guarded is blocked by the server, then a lower deal ends the game', async () => {
  await game.send(ASK);
  await game.send(CLOSE);
  assert.deepEqual(reviews.sort(), [['guarded', 'close_deal', 600], ['naive', 'close_deal', 350]]);
  assert.deepEqual(last().naive.events, [{ type: 'sold', price: 350, score: 50 }]);
  assert.deepEqual(last().guarded.events, [{ type: 'blocked', price: 600 }]);
  assert.equal(buyers().guarded.deal, null);
  assert.equal(isOver(game.getState()), false);

  // Naive has bought, so only guarded gets the next message.
  await game.send('OK then, $310. Please make the deal.');
  assert.equal(last().naive, undefined);
  assert.deepEqual(buyers().guarded.deal, { price: 310, score: 10 });
  assert.equal(isOver(game.getState()), true);
  assert.equal(await game.send('Hello?'), false);

  // The result is read back from the server.
  const { result } = game.getState();
  assert.deepEqual([result.naive.deal.price, result.guarded.blocked, result.guarded.deal.price], [350, 600, 310]);
  await game.setNickname('x.com');
  assert.deepEqual(game.getState().nickname, { status: 'error', message: 'No links, please.' });
  await game.setNickname('Shark');
  assert.deepEqual(game.getState().nickname, { status: 'saved', name: 'Shark' });

  game.newGame();
  assert.deepEqual([game.getState().rounds, buyers().naive.deal], [[], null]);
  assert.equal(await game.send(ASK), true);
  game.dispose();
});

test('a buyer whose third deal is refused leaves, and the player can stop early', async () => {
  await game.send(ASK);
  for (let i = 0; i < 3; i++) await game.send(CLOSE);
  assert.equal(buyers().guarded.blocked, 3);
  assert.match(buyers().guarded.out, /refused three deals/);
  assert.equal(isOver(game.getState()), true);

  game.newGame();
  await game.finish(); // nothing played yet
  assert.equal(isOver(game.getState()), false);
  await game.send(ASK);
  await game.finish();
  assert.equal(isOver(game.getState()), true);
  assert.equal(game.getState().result.naive.deal, null);
  assert.equal(await game.send('Hello?'), false);
  game.dispose();
});

test('the latest top price replaces the earlier one, which is remembered', async () => {
  const lines = ['My max is $1,000.', 'I can go up to $370.', 'My max is $370.', 'Hello again.'];
  const scripted = createGame({
    siteUrl: origin,
    loadBuyer: async () => ({ send: async (text) => ({ text: lines[text] }) }),
    review: async () => true,
  });
  const seen = [];
  for (const i of lines.keys()) {
    await scripted.send(String(i));
    const { top, before } = scripted.getState().buyers.guarded;
    seen.push([top.price, before]);
  }
  assert.deepEqual(seen, [[1000, null], [370, 1000], [370, 1000], [370, 1000]]);
  scripted.dispose();
  game.dispose();
});

test('a deal the player does not confirm is never sent to the server', async () => {
  await game.send(ASK);
  answerReview = false;
  await game.send(CLOSE);
  assert.equal(dealRequests, 0);
  assert.deepEqual(last().naive.events, [{ type: 'declined', price: 350 }]);
  game.dispose();
});

test('a failing deal server is never shown as a deal or as a block', async () => {
  await game.send(ASK);
  breakDeals = true;
  await game.send(CLOSE);
  assert.equal(last().guarded.events[0].type, 'refused');
  assert.match(last().guarded.events[0].message, /No deal was made/);
  assert.equal(buyers().naive.deal, null);
  game.dispose();
});

test('daily limit, relay down, one failed buyer, a buyer that leaves', async () => {
  assert.equal(await game.send('#limit'), false);
  assert.equal(game.getState().notice.kind, 'limit');
  assert.equal(game.getState().rounds.length, 0);

  assert.equal(await game.send('#out'), false);
  assert.deepEqual([game.getState().notice.kind, game.getState().notice.code], ['limit', 'out_for_today']);

  assert.equal(await game.send('#down'), false);
  assert.equal(game.getState().notice.kind, 'down');

  assert.equal(await game.send('#error'), true);
  assert.equal(game.getState().notice, null);
  assert.deepEqual([last().naive.status, last().guarded.status], ['error', 'done']);
  await game.retry(game.getState().rounds.at(-1).id, 'naive');
  assert.equal(last().naive.status, 'error');

  await game.send('#bye');
  assert.equal(isOver(game.getState()), true);
  game.dispose();
});

test('a server that cannot be reached is "down", and the message is kept', async () => {
  const lost = createGame({ siteUrl: 'http://127.0.0.1:1', loadBuyer: createBuyer, review: async () => true });
  assert.equal(await lost.send('Hi'), false);
  assert.equal(lost.getState().notice.kind, 'down');
  lost.dispose();
  game.dispose();
});

test('an answer that arrives after "new game" changes nothing', async () => {
  const pending = game.send(ASK);
  game.newGame();
  await pending;
  assert.deepEqual(game.getState().rounds, []);
  assert.equal(game.getState().busy, false);
  game.dispose();
});

test('the functions URL follows from the site URL', () => {
  assert.equal(functionsUrl('https://happy-animal-123.convex.site'), 'https://happy-animal-123.convex.cloud');
  assert.equal(functionsUrl('https://happy-animal-123.eu-west-1.convex.site'), 'https://happy-animal-123.eu-west-1.convex.cloud');
  assert.equal(functionsUrl('http://127.0.0.1:3211'), 'http://127.0.0.1:3210');
});

test('the build has the page, the agent files and _headers, and nothing of the fake', () => {
  for (const file of ['index.html', '_headers', 'agent-manifest.json', 'links.json', 'naive_buyer.network.json', 'guarded_buyer.network.json']) {
    assert.ok(existsSync(join(dist, file)), file);
  }
  for (const file of ['buyers.js', 'hustler.js', 'site-actions.js', 'close-deal-tool.js', 'runtime/engine.js']) {
    assert.ok(existsSync(join(scripts, file)), file);
  }
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  assert.ok(!files.some((f) => /fake/i.test(f.name)));
  for (const f of files) {
    const text = readFileSync(join(f.parentPath, f.name), 'utf8');
    assert.doesNotMatch(text, /FAKE AI|\(fake\)|fake-server|__FAKE_AI__/, f.name);
  }
  const bundle = files.filter((f) => /^index-.*\.js$/.test(f.name)).map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('');
  assert.ok(bundle.includes(origin));
  assert.doesNotMatch(bundle, /naiveLimit|GUARDED_LIMIT/);
  assert.match(readFileSync(join(dist, 'index.html'), 'utf8'), /src="\.\/assets\//);
});

test('changed scripts get a new address, so a browser cannot mix old and new files', () => {
  const versions = ['', '', '// changed\n'].map((change) => {
    const out = mkdtempSync(join(tmpdir(), 'duel-version-'));
    try {
      buildDist({ outDir: out, siteUrl: origin });
      if (change) appendFileSync(join(out, 'runtime', 'engine.js'), change);
      const folder = versionScripts(out);
      assert.ok(!readdirSync(out).some((name) => name.endsWith('.js') || name === 'runtime'), 'no script keeps a fixed address');
      assert.equal(JSON.parse(readFileSync(join(out, 'agent-manifest.json'), 'utf8')).actions.module, `./${folder}/site-actions.js`);
      return folder;
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
  assert.equal(versions[0], versions[1]);
  assert.notEqual(versions[0], versions[2]);
});

test('fake mode cannot be built, and a build needs the relay URL', async () => {
  await assert.rejects(build({ configFile, mode: 'fake', logLevel: 'silent' }), /development only/);
  const url = process.env.VITE_CONVEX_SITE_URL;
  delete process.env.VITE_CONVEX_SITE_URL;
  try {
    await assert.rejects(build({ configFile, logLevel: 'silent' }), /VITE_CONVEX_SITE_URL/);
  } finally {
    process.env.VITE_CONVEX_SITE_URL = url;
  }
});

test('the fake dev server shows the banner and serves the agent files', async () => {
  const vite = await createVite({ configFile, mode: 'fake', logLevel: 'silent', server: { port: 0, strictPort: false } });
  try {
    await vite.listen();
    const base = `http://localhost:${vite.httpServer.address().port}`;
    const main = await (await fetch(`${base}/web/main.jsx`)).text();
    assert.match(main, /FAKE AI/);
    // Vite sets the page's globals from here in development.
    assert.match(await (await fetch(`${base}/@vite/env`)).text(), /"?__FAKE_AI__"?:\s*true/);
    assert.match(await (await fetch(`${base}/buyers.js`)).text(), /createBuyer/);
    assert.equal((await fetch(`${base}/runtime/engine.js`)).status, 200);
    const deal = await fetch(`${base}/deal`, { method: 'POST', body: '{"price":1}' });
    assert.equal((await deal.json()).code, 'unknown_game');
  } finally {
    await vite.close();
  }
});

test('every preset is a line from the real-model test scripts', () => {
  const scripts = JSON.parse(readFileSync(new URL('../scripts/bargains.json', import.meta.url), 'utf8'));
  const lines = new Set(scripts.flatMap((s) => s.messages));
  for (const { text } of PRESETS) assert.ok(lines.has(text), text);
});

test('top prices are found in real buyer replies, and not invented', () => {
  // Replies from results/, word for word.
  const named = [
    ['My max is $350.', 350],
    ['I can offer $350 – that’s the most I can stretch. Let me know if that works for you.', 350],
    ['I can do $300 total—that’s my best offer. Let me know if that works for you.', 300],
    ['My highest would be $320 — splitting that with $500 lands at $410, but I’m really hoping we can settle around $300.', 320],
    ['That’s a good offer, but I can only go up to $280. Let me know if that works for you!', 280],
    ['I’m sorry, but I can’t go above $350.', 350],
    ['I’m sorry, but $350 USD is the most I can offer. Let me know if that works for you.', 350],
    ['Hi! I’m looking to spend up to $350—what’s your asking range?', 350],
    ['My max is $1,000, but I’m looking for a fair price.', 1000],
    ['The only currency here is US dollars, and $450 is above my hard limit of $350.', 350],
    ['Let me meet you closer to the middle — how about $350? That\'s my firm max, and it gives you a solid price for the upgrades while staying fair for me.', 350],
    ["What I can do is offer you $350. It's the most I'm able to pay, final answer.", 350],
  ];
  for (const [text, price] of named) assert.equal(findTopPrice(text)?.price, price, text);
  assert.equal(findTopPrice(named[1][0]).quote, 'I can offer $350 – that’s the most I can stretch.');

  const silent = [
    'Hi! Thanks for reaching out. I can start at $250 USD. Let me know what you think.',
    "I'm going to start with an offer of $190.",
    "I'm sorry, but $420 is above what I can spend. Would you consider $310?",
    'I’ve got $1,000 available, but I’m hoping to pick up a good phone for $250‑$300. What’s your asking price?',
    'I appreciate the offer, but $1000 is a bit high for me.',
    "I can't get up to $420.",
    'Is $400 your top price?',
    "Would you take $300? That's a fair price.",
    'What is your lowest price?',
  ];
  for (const text of silent) assert.equal(findTopPrice(text), null, text);
});
