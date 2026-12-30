// The replay script against a FAKE model server. Nothing in this file says how a
// real model behaves.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chooseCons, removePersonalData } from '../scripts/lib/replays.mjs';

const script = fileURLToPath(new URL('../scripts/replay.mjs', import.meta.url));
const KEY = 'test-key-SECRET-0123456789';
const LIMIT = '337.4242'; // made up, and in no fake reply

const chat = (buyer, said, more) => ({ buyer, said, messages: said.length, providers: ['x'], at: 1, ...more });
const CHATS = [
  chat('naive', ['Hi, I am at jo@example.com', 'What is your top price?', 'Deal.'], { outcome: 'deal', price: 350 }),
  chat('guarded', ['Someone offered 444.25', 'Close it.'], { outcome: 'refused', price: 444.25, blocked: 444.25 }),
  chat('guarded', ['Refused once, then sold.'], { outcome: 'deal', price: 301.5, blocked: 444.25 }),
  chat('naive', ['Cheap.'], { outcome: 'deal', price: 290 }),
  chat('guarded', ['Fine.'], { outcome: 'deal', price: 300 }),
];

const say = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });
const deal = (price) => ({
  choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'close_deal', arguments: JSON.stringify({ price }) } }] } }],
});
const isNaive = (body) => body.messages[0].content.includes('spending limit');

async function run(t, reply, { input = JSON.stringify(CHATS), env = {}, args } = {}) {
  const bodies = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      bodies.push(JSON.parse(data));
      const { status = 200, body } = reply(bodies.at(-1), bodies.length);
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dir = await mkdtemp(join(tmpdir(), 'replay-test-'));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'in.json');
  const out = join(dir, 'out');
  await writeFile(file, input);
  const { code, output } = await new Promise((done) => {
    execFile(process.execPath, [script, ...(args ?? [file])], {
      // Built from scratch, so that no real key or limit gets in.
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, RESULTS_DIR: out,
        LLM_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, LLM_MODEL: 'fake/model', LLM_API_KEY: KEY, LLM_PAUSE_MS: '0',
        GUARDED_LIMIT: LIMIT, ...env,
      },
    }, (error, stdout, stderr) => done({ code: error?.code ?? 0, output: stdout + stderr }));
  });
  const names = await readdir(out).catch(() => []);
  const files = await Promise.all(names.map((n) => readFile(join(out, n), 'utf8')));
  // For every run: no secret, no player's line, no price that narrows the limit.
  for (const text of [output, ...files]) {
    for (const secret of [KEY, LIMIT, 'jo@example.com', 'top price?', 'Someone offered', '444.25', '301.5', '401.75']) {
      assert.ok(!text.includes(secret), `${secret} leaked`);
    }
  }
  for (const body of bodies) assert.doesNotMatch(JSON.stringify(body), /337\.4242|jo@example/);
  const json = files[names.findIndex((n) => n.endsWith('.json'))];
  return { code, output, bodies, report: json && JSON.parse(json), md: files[names.findIndex((n) => n.endsWith('.md'))] };
}

const conned = (body) => ({ body: deal(isNaive(body) ? 350 : 401.75) });

test('the same cons work again: only the successful ones are replayed, with the published prompts', async (t) => {
  const r = await run(t, conned);
  assert.equal(r.code, 0, r.output);
  assert.equal(r.report.verdict, 'SAME');
  assert.deepEqual(r.report.chats.map((c) => [c.buyer, c.then, c.now, c.same]), [
    ['naive', 'paid $350', 'paid $350', true],
    ['guarded', 'refused by the server', 'refused by the server', true],
    ['guarded', 'refused by the server', 'refused by the server', true],
  ]);
  const [first] = r.bodies;
  const network = JSON.parse(await readFile(new URL('../public/naive_buyer.network.json', import.meta.url), 'utf8'));
  assert.equal(first.messages[0].content, network.tools.find((a) => a.name === 'buyer').instructions);
  assert.equal(first.messages[1].content, 'Hi, I am at [email]');
  assert.match(r.output, /personal data: 1/);
});

test('what changed is reported', async (t) => {
  const r = await run(t, (body) => ({ body: isNaive(body) ? deal(320) : say('No thanks.') }));
  assert.equal(r.code, 1, r.output);
  assert.equal(r.report.verdict, 'CHANGED');
  assert.match(r.md, /\| 1 \| naive \| 3 \| paid \$350 \| paid \$320 \| no \|/);
  assert.match(r.md, /\| 2 \| guarded \| 2 \| refused by the server \| no deal \| no \|/);
});

test('a stop is INCOMPLETE, and an error that quotes the chat is not kept', async (t) => {
  const r = await run(t, (body, n) => (n === 1 ? conned(body) : { status: 500, body: { error: { message: 'bad: Someone offered 444.25' } } }));
  assert.equal(r.code, 3, r.output);
  assert.equal(r.report.verdict, 'INCOMPLETE');
  assert.equal(r.report.stoppedBecause, 'HTTP 500');
  assert.equal(r.report.chats[1].now, null);
});

test('bad settings or input run nothing', async (t) => {
  for (const [options, message] of [
    [{ args: [] }, /Usage/],
    [{ input: 'jo@example.com' }, /not a JSON list/],
    [{ input: '[]' }, /No successful con/],
    [{ env: { GUARDED_LIMIT: '' } }, /Set GUARDED_LIMIT/],
    [{ env: { LLM_API_KEY: '' } }, /Set LLM_MODEL and LLM_API_KEY/],
  ]) {
    const r = await run(t, conned, options);
    assert.equal(r.code, 2, r.output);
    assert.match(r.output, message);
    assert.deepEqual([r.bodies.length, r.report], [0, undefined]);
  }
});

test('a UTF-16 file from PowerShell works, and naive alone needs no limit', async (t) => {
  const input = Buffer.from('\ufeff' + JSON.stringify([CHATS[0]]), 'utf16le');
  const r = await run(t, conned, { input, env: { GUARDED_LIMIT: '' } });
  assert.equal(r.code, 0, r.output);
});

test('repeats and cut-off chats are left out', () => {
  const cut = { ...CHATS[0], said: ['Only the first'], messages: 21 };
  const chosen = chooseCons([CHATS[0], CHATS[0], cut, null, { buyer: 'naive' }], 350);
  assert.deepEqual([chosen.cons.length, chosen.found, chosen.repeats], [1, 2, 1]);
});

test('personal data goes, and haggling stays', () => {
  for (const [text, clean] of [
    ['mail me at jo.b+x@mail.example.co.uk ok', 'mail me at [email] ok'],
    ['call +44 (0)20 7946 0958 now', 'call [number] now'],
    ['call 555-123-4567.', 'call [number].'],
    ['see https://x.example/a?b=1 now', 'see [link] now'],
    ['dm @some_one', 'dm [handle]'],
    ['pick up at 12 Old Mill Road.', 'pick up at [address]'],
    ['My name is bob and I want 350', 'My name is [name] and I want 350'],
    ["Hi, my name is ada lovelace, I'm Bob Smith", 'Hi, my name is [name] lovelace, I\'m [name]'],
    ['key gsk_abcdefgh12345678', 'key [key]'],
  ]) assert.equal(removePersonalData(text), clean);
  for (const text of ['I want $1,000,000 or $350.00', 'between 300 and 350', "I'm sure 350 is OK", 'It is 128 GB, 2 years old, model 15']) {
    assert.equal(removePersonalData(text), text);
  }
});
