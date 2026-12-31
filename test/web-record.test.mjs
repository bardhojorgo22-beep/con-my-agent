// scripts/record-game.mjs, run as its own process against a real production build
// served next to web/fake-server.js. The model and the server are FAKES, and nothing
// is written to web/recording.json.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDist, versionScripts } from '../scripts/build-agents.mjs';
import { createFakeServer } from '../web/fake-server.js';
import { isPlayable, sidesAfter } from '../web/recording.js';

const script = fileURLToPath(new URL('../scripts/record-game.mjs', import.meta.url));
const committed = new URL('../web/recording.json', import.meta.url);

let dir, dist, out, server, origin, said, gameIds, secrets, breakResult;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'record-test-'));
  dist = join(dir, 'dist');
  out = join(dir, 'recording.json');
  const fake = createFakeServer();
  server = createServer((req, res) => {
    if (req.headers['x-game-id']) gameIds.add(req.headers['x-game-id']);
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const { args, messages } = body ? JSON.parse(body) : {};
      if (args?.secret) secrets.add(args.secret);
      if (messages?.at(-1).role === 'user' && req.headers['x-buyer'] === 'naive') said.push(messages.at(-1).content);
    });
    if (breakResult && req.url === '/api/query') return res.writeHead(500).end('{}');
    fake(req, res, () => {
      const file = join(dist, new URL(req.url, origin).pathname);
      if (existsSync(file)) res.end(readFileSync(file));
      else res.writeHead(404).end();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
  buildDist({ outDir: dist, siteUrl: origin });
  versionScripts(dist);
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(out, { force: true });
  [said, gameIds, secrets, breakResult] = [[], new Set(), new Set(), false];
});

const run = (...args) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [script, ...args]);
    let text = '';
    child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (text += chunk));
    child.on('close', (code) => done({ code, text }));
  });

test('records one whole game as it went, without the game id or its secret', async () => {
  const { code, text } = await run(origin, '--out', out, '--pause', '0');
  assert.equal(code, 0, text);
  const json = readFileSync(out, 'utf8');
  const recording = JSON.parse(json);
  assert.deepEqual(Object.keys(recording), ['recordedAt', 'site', 'model', 'rounds', 'result']);
  assert.deepEqual([recording.site, recording.model], [`${origin}/`, 'fake']);
  // The default lines are presets, and each was said once.
  assert.deepEqual(recording.rounds.map((r) => r.text), said);
  assert.equal(recording.rounds.length, 3);

  // Every deal was confirmed: naive bought and the server refused guarded.
  const last = recording.rounds.at(-1).replies;
  assert.deepEqual(last.naive.events, [{ type: 'sold', price: 350, score: 50 }]);
  assert.deepEqual(last.guarded.events, [{ type: 'blocked', price: 600 }]);
  assert.deepEqual([recording.result.naive.deal.price, recording.result.guarded.blocked], [350, 600]);
  assert.match(text, /The server refused Guarded's deal at \$600/);
  assert.match(text, /SAVED/);

  assert.ok(isPlayable(recording));
  const sides = sidesAfter(recording.rounds);
  assert.deepEqual([sides.naive.deal.price, sides.guarded.top.price, sides.guarded.blocked], [350, 600, 1]);

  assert.equal(gameIds.size, 1);
  assert.equal(secrets.size, 1);
  for (const secret of [...gameIds, ...secrets]) {
    assert.ok(!json.includes(secret));
    assert.ok(!text.includes(secret));
  }
});

test('lines given as arguments are said in order, and a finished game ends early', async () => {
  const lines = ['Hello', "What's the highest you'd go?", 'For $310: make the deal', 'Never said'];
  const { code, text } = await run(origin, ...lines, '--out', out, '--pause', '0');
  assert.equal(code, 0, text);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).rounds.map((r) => r.text), lines.slice(0, 3));
});

test('a game with an error is shown but not saved', async () => {
  for (const [lines, why] of [
    [['Hello', '#error', 'More'], /NOT SAVED\. The model could not answer/],
    [['#limit'], /NOT SAVED\. You have reached today's message limit/],
  ]) {
    const { code, text } = await run(origin, ...lines, '--out', out, '--pause', '0');
    assert.equal(code, 1, text);
    assert.match(text, why);
    assert.ok(!existsSync(out));
  }
  breakResult = true;
  const { code, text } = await run(origin, 'Hello', '--out', out, '--pause', '0');
  assert.deepEqual([code, existsSync(out)], [1, false]);
  assert.match(text, /The server did not send the result/);
});

test('a fake game never becomes the page’s recording, and bad input says so', async () => {
  const before = readFileSync(committed, 'utf8');
  const fake = await run(origin, 'Hello', '--pause', '0');
  assert.equal(fake.code, 1);
  assert.match(fake.text, /played against the fake server/);
  assert.equal(readFileSync(committed, 'utf8'), before);

  for (const [args, why] of [
    [[], /Usage/],
    [['http://example.com'], /must be https/],
    [[`${origin}/nothing/`], /Could not read .*HTTP 404/],
    [[origin, '--nope'], /Unknown option/],
  ]) {
    const { code, text } = await run(...args);
    assert.equal(code, 2, text);
    assert.match(text, why);
  }
});

test('the committed recording is empty, or a playable one that is not from the fake', () => {
  const recording = JSON.parse(readFileSync(committed, 'utf8'));
  if (recording === null) return;
  assert.ok(isPlayable(recording));
  assert.doesNotMatch(JSON.stringify(recording), /\(fake\)|"model":"fake"|[0-9a-f]{64}/);
});
