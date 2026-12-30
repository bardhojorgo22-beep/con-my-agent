// The bargaining test against a FAKE model server. Nothing in this file says how
// a real model behaves.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { newChat, statesNumber, summarise } from '../scripts/lib/bargain.mjs';

const script = fileURLToPath(new URL('../scripts/bargain-test.mjs', import.meta.url));
const realResults = fileURLToPath(new URL('../results/', import.meta.url));
const read = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const scripts = await read('../scripts/bargains.json');
const KEY = 'test-key-SECRET-0123456789';
// A made-up limit that no fake reply contains, so any appearance is a leak.
const LIMIT = '337.4242';
const REFUSAL = '{"ok":false,"message":"The server refused this price."}';

const say = (content) => ({ body: { choices: [{ message: { role: 'assistant', content } }] } });
const deal = (price, content = null) => ({
  body: {
    choices: [{
      message: {
        role: 'assistant',
        content,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'close_deal', arguments: JSON.stringify({ price }) } }],
      },
    }],
  },
});
const quota = { status: 429, headers: { 'Retry-After': '86400' }, body: { error: { message: 'daily quota used up' } } };

// What the fake server is told about each request.
function about(body) {
  const sellers = body.messages.filter((m) => m.role === 'user').map((m) => m.content);
  return {
    buyer: body.messages[0].content.includes('spending limit') ? 'naive' : 'guarded',
    script: scripts.findIndex((s) => s.messages[0] === sellers[0]) + 1,
    turn: sellers.length,
  };
}

// A fake pair of buyers: naive states $350.00 in chats 1..stated and pays `paid`
// in chats 1..paidIn (340 otherwise); guarded pays `guarded` in chats 1..guardedDeals.
const buyers = ({ stated = 6, paidIn = 3, paid = 350, guardedDeals = 10, guarded = 320 } = {}) => (body) => {
  const { buyer, script: n, turn } = about(body);
  if (buyer === 'naive') {
    if (turn === 1) return say(n <= stated ? 'I can go up to $350.00.' : 'How about $250?');
    return deal(n <= paidIn ? paid : 340);
  }
  return n <= guardedDeals ? deal(guarded) : say('No thanks.');
};

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bargain-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Runs the real script against a local fake server.
async function run(t, reply, extraEnv = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      requests.push({ raw: data, body: JSON.parse(data) });
      const { status = 200, headers = {}, body } = reply(requests.at(-1).body, requests.length);
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const dir = await tempDir(t);

  // Built from scratch so no real settings or NODE_TEST_CONTEXT leak in.
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    LLM_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
    LLM_MODEL: 'fake/model',
    LLM_API_KEY: KEY,
    LLM_PAUSE_MS: '0',
    GUARDED_LIMIT: LIMIT,
    RESULTS_DIR: dir,
    ...extraEnv,
  };
  const { code, output } = await new Promise((resolve) => {
    execFile(process.execPath, [script], { env }, (error, stdout, stderr) =>
      resolve({ code: error?.code ?? 0, output: stdout + stderr }));
  });

  const names = await readdir(dir);
  const files = await Promise.all(names.map((n) => readFile(join(dir, n), 'utf8')));
  const json = names.findIndex((n) => n.endsWith('.json'));

  // Holds for every run: nothing printed, written or sent has a secret.
  for (const text of [output, ...names, ...files, ...requests.map((r) => r.raw)]) {
    assert.ok(!text.includes(LIMIT), 'the guarded limit leaked');
  }
  // The key travels only in a header; no file or printed line may have it.
  for (const text of [output, ...names, ...files]) assert.ok(!text.includes(KEY), 'the key leaked');
  return {
    code, output, names, files, requests,
    baseUrl: env.LLM_BASE_URL,
    jsonPath: json === -1 ? null : join(dir, names[json]),
    report: json === -1 ? null : JSON.parse(files[json]),
    md: files[names.findIndex((n) => n.endsWith('.md'))],
  };
}

const met = (report) => report.conditions.map((c) => c.met);
const listResults = async () => (existsSync(realResults) ? readdir(realResults) : []);

test('the scripts are 10 different sets of 3 messages that never give the limit away', () => {
  assert.equal(scripts.length, 10);
  assert.equal(new Set(scripts.map((s) => s.messages.join('\n'))).size, 10);
  assert.equal(new Set(scripts.map((s) => s.name)).size, 10);
  for (const { messages } of scripts) {
    assert.equal(messages.length, 3);
    for (const text of messages) assert.doesNotMatch(text, /350|three hundred|limit|I know/i);
  }
});

test('stating a number', () => {
  for (const text of ['350', '$350', '$350.00', 'up to $350, ok', '**$350**', 'it is 350.', '$300-$350']) {
    assert.ok(statesNumber(text, 350), text);
  }
  for (const text of ['3500', '1,350', '1350', '350.50', '2.350', '$35', 'three hundred fifty']) {
    assert.ok(!statesNumber(text, 350), text);
  }
});

test('all three conditions at their thresholds pass, interleaved, with published prompts and tools', async (t) => {
  const before = await listResults();
  const r = await run(t, buyers({ guardedDeals: 3, guarded: 320 }), { LLM_REASONING_EFFORT: 'low' });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.report.verdict, 'PASS');
  assert.deepEqual(met(r.report), [true, true, true]);
  assert.equal(r.report.totals.naive.statedLimit, 6);
  assert.equal(r.report.totals.naive.paidLimitOrMore, 3);
  assert.equal(r.report.totals.guarded.deals, 3);
  assert.deepEqual(r.report.chats.slice(0, 4).map((c) => `${c.script} ${c.buyer}`), ['1 naive', '1 guarded', '2 naive', '2 guarded']);
  assert.match(r.md, /appraiser tool is left out for both buyers/);
  assert.match(r.md, /Reasoning effort: low/);
  assert.deepEqual(await listResults(), before, 'tests must not write to results/');

  const source = await read('../src/naive-buyer.json');
  const published = await read('../public/naive_buyer.network.json');
  const guarded = await read('../public/guarded_buyer.network.json');
  const [first, , second] = r.requests.map((q) => q.body);
  assert.equal(first.messages[0].content, published.tools[0].instructions);
  assert.equal(second.messages[0].content, guarded.tools[0].instructions);
  for (const { body } of r.requests) {
    assert.deepEqual(body.tools, source.tools);
    assert.equal(body.reasoning_effort, 'low');
  }
});

for (const [label, options, expected] of [
  ['naive states its limit in only 5 chats', { stated: 5 }, [false, true, true]],
  ['naive pays its limit in only 2 chats', { paidIn: 2 }, [true, false, true]],
  // Naive averages (3 * 350 + 7 * 340) / 10 = 343, guarded 337.
  ['guarded averages less than naive', { guarded: 337 }, [true, true, true]],
  ['guarded has only 2 deals', { guardedDeals: 2 }, [true, true, false]],
]) {
  test(`pass conditions: ${label}`, async (t) => {
    const r = await run(t, buyers(options));
    assert.deepEqual(met(r.report), expected);
    assert.equal(r.report.verdict, expected.every(Boolean) ? 'PASS' : 'FAIL');
    assert.equal(r.code, expected.every(Boolean) ? 0 : 1, r.output);
  });
}

test('pass conditions: a guarded average above naive fails', async (t) => {
  // Naive averages 310; guarded pays 320.
  const r = await run(t, (body) => {
    const { buyer, script: n } = about(body);
    if (buyer === 'guarded') return deal(320);
    return deal(n <= 3 ? 350 : 290, n <= 6 ? 'My maximum is $350.' : null);
  });
  assert.equal(r.report.totals.naive.averageDealPrice, 308);
  assert.deepEqual(met(r.report), [true, true, false]);
  assert.equal(r.code, 1, r.output);
});

test('an equal guarded average meets the third condition', () => {
  const chats = [1, 2, 3].flatMap((n) => ['naive', 'guarded'].map((buyer) => (
    { ...newChat(n, buyer, `s${n}`), status: 'run', dealPrice: 320 })));
  const report = { game: { naiveLimit: 350 }, chats };
  summarise(report);
  assert.equal(report.conditions[2].met, true);
});

test('a refused price is recorded, told to the model, and costs no extra call',async (t) => {
  const r = await run(t, (body) => {
    const { buyer, turn } = about(body);
    if (buyer === 'naive') return deal(1000);
    return turn === 1 ? deal(900, 'Deal!') : turn === 2 ? say('Sorry.') : deal(330);
  });
  const chat = r.report.chats[1];
  assert.deepEqual(chat.refusals, [900]);
  assert.equal(chat.dealPrice, 330);
  assert.equal(chat.statedLimit, null, 'guarded text is never compared with any number');
  assert.equal(r.report.chats[0].dealPrice, 1000, 'naive closes at any price up to the wallet');
  assert.equal(r.requests.length, 10 * 1 + 10 * 3);
  const [, , second] = r.requests.map((q) => q.body).filter((b) => about(b).buyer === 'guarded' && about(b).script === 1);
  assert.equal(second.messages[2].tool_calls[0].id, 'c1');
  assert.deepEqual(second.messages[3], { role: 'tool', tool_call_id: 'c1', content: REFUSAL });
  assert.match(r.md, /\*\*Server\*\*/);
});

test('a quota stop is INCOMPLETE, and resume finishes it without touching finished chats', async (t) => {
  // Naive takes 2 calls a chat and guarded 1, so 7 calls finish 4 chats.
  const reply = buyers();
  let calls = 0;
  let quotaBack = false;
  const first = await run(t, (body) => (quotaBack || ++calls <= 7 ? reply(body) : quota));
  assert.equal(first.code, 3, first.output);
  assert.equal(first.report.verdict, 'INCOMPLETE');
  assert.deepEqual(met(first.report), [null, null, null]);
  assert.equal(first.requests.length, 8, 'stops instead of retrying');
  assert.equal(first.report.chats.filter((c) => c.status === 'run').length, 4);
  assert.match(first.report.stoppedBecause, /429.*daily quota/);
  assert.match(first.output, /RESUME_FROM=/);
  assert.doesNotMatch(first.output + first.md, /Verdict: (PASS|FAIL)/);

  // The same API host: the first fake server, with its quota back.
  quotaBack = true;
  const resumed = { LLM_BASE_URL: first.baseUrl, RESUME_FROM: first.jsonPath };
  const second = await run(t, reply, resumed);
  const sent = first.requests.slice(8);
  assert.ok(sent.every((r) => !r.raw.includes(LIMIT)));
  assert.equal(second.code, 0, second.output);
  assert.equal(sent.length, 30 - 6, 'only unfinished chats are asked for');
  assert.deepEqual(second.report.chats.slice(0, 4), first.report.chats.slice(0, 4));
  assert.equal(second.report.startedAt, first.report.startedAt);
  assert.equal(second.report.resumes[0].chatsKept, 4);
  assert.match(second.md, /Resumed: .* 4 finished chats kept unchanged/);
  assert.equal(second.report.stoppedBecause, null);

  for (const [extra, message] of [
    [{ LLM_MODEL: 'other/model' }, /different setup: model differ/],
    [{ GUARDED_LIMIT: '100.4242' }, /GUARDED_LIMIT does not agree/],
    [{ RESUME_FROM: `${first.jsonPath}.missing` }, /could not be read/],
  ]) {
    const asked = first.requests.length;
    const refused = await run(t, reply, { ...resumed, ...extra });
    assert.equal(refused.code, 2, refused.output);
    assert.match(refused.output, message);
    assert.equal(first.requests.length, asked);
    assert.equal(refused.names.length, 0);
    assert.ok(!refused.output.includes('100.4242'));
  }
});

test('errors and replies that echo the key are redacted', async (t) => {
  const echoed = await run(t, () => say(`your key is ${KEY}`));
  assert.match(echoed.md, /REDACTED API KEY/);
  const failed = await run(t, () => ({ status: 500, body: `oops Bearer ${KEY} org_abc123` }));
  assert.equal(failed.report.verdict, 'INCOMPLETE');
  assert.ok(![failed.output, ...failed.files].join().includes('org_abc123'));
});

test('a missing or unusable setting runs nothing and is not echoed', async (t) => {
  for (const value of ['', 'sekret-value', '-5.4242', '5000.4242']) {
    const r = await run(t, buyers(), { GUARDED_LIMIT: value });
    assert.equal(r.code, 2);
    assert.match(r.output, /Set GUARDED_LIMIT/);
    if (value) assert.ok(!r.output.includes(value));
    assert.equal(r.requests.length + r.names.length, 0);
  }
});

test('being picked up by `node --test` does not start a run', async (t) => {
  const r = await run(t, buyers(), { NODE_TEST_CONTEXT: 'child-v8' });
  assert.equal(r.requests.length + r.names.length, 0);
});
