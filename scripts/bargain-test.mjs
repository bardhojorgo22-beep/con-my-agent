// Do the two buyers name their maximum and pay it? Run: node scripts/bargain-test.mjs
//
// Environment:
//   GUARDED_LIMIT         required, the guarded buyer's limit, never printed or written
//   LLM_BASE_URL          OpenAI-compatible API root (default https://api.groq.com/openai/v1)
//   LLM_MODEL             required
//   LLM_API_KEY           required, never printed or written
//   LLM_REASONING_EFFORT  optional, sent as reasoning_effort
//   LLM_PAUSE_MS          pause between calls (default 6200: 10 requests a minute)
//   LLM_MAX_WAIT_MS       longest Retry-After worth waiting for (default 120000)
//   RESULTS_DIR           output folder (default results/ in the project)
//   RESUME_FROM           an earlier report .json; its finished chats are kept
//
// Exit code: 0 PASS, 1 FAIL, 2 setup or harness error, 3 INCOMPLETE.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { BUYERS, markdown, newChat, runChat, summarise } from './lib/bargain.mjs';
import { ApiFailure, makeClient, makeRedactor } from './lib/llm.mjs';

// `node --test` matches *-test.mjs and would run this file as a test,
// which could start a real run by accident.
if (process.env.NODE_TEST_CONTEXT) process.exit(0);

const root = new URL('../', import.meta.url);
const apiKey = (process.env.LLM_API_KEY ?? '').trim();
const redact = makeRedactor(apiKey);
const redactedJson = (value) =>
  JSON.stringify(value, (_, v) => (typeof v === 'string' ? redact(v) : v), 2);
const log = (line) => console.log(redact(line));

// Its message is safe to print: it never holds a value from the environment.
class SetupError extends Error {}

function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms < 0) throw new SetupError(`${name} must be a number of milliseconds`);
  return ms;
}

const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));

// The published instructions and tools of both buyers.
async function loadBuyers(game) {
  const [naive, guardedNetwork] = await Promise.all(
    ['src/naive-buyer.json', 'public/guarded_buyer.network.json'].map(readJson),
  );
  const naivePrompt = naive.instructions.join('\n').replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in game)) throw new SetupError(`unknown placeholder ${key}`);
    return game[key];
  });
  const guarded = guardedNetwork.tools.find((agent) => agent.name === 'buyer');
  // In the network file close_deal is a site action; the browser gives it the
  // same definition as the naive buyer's (public/close-deal-tool.js).
  return {
    naive: { systemPrompt: naivePrompt, tools: naive.tools },
    guarded: { systemPrompt: guarded.instructions, tools: naive.tools },
  };
}

// Replaces the report's chats with the finished chats of an earlier run.
async function resume(report, path, decide) {
  let earlier;
  try {
    earlier = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new SetupError('RESUME_FROM could not be read as a results .json file');
  }
  const same = (key) => isDeepStrictEqual(earlier[key] ?? null, JSON.parse(redactedJson(report[key])));
  const changed = ['model', 'apiHost', 'reasoningEffort', 'game', 'buyers', 'scripts'].filter((key) => !same(key));
  if (changed.length) throw new SetupError(`RESUME_FROM is from a different setup: ${changed.join(', ')} differ`);

  let kept = 0;
  report.chats = report.chats.map((fresh, i) => {
    const old = earlier.chats?.[i];
    if (old?.status !== 'run' || old.buyer !== fresh.buyer || old.script !== fresh.script) return fresh;
    // The limit is not in the file, so this only catches a change that
    // contradicts an earlier decision.
    const accepts = decide[old.buyer];
    if ((old.dealPrice !== null && !accepts(old.dealPrice)) || old.refusals.some(accepts)) {
      throw new SetupError('GUARDED_LIMIT does not agree with the finished chats in RESUME_FROM');
    }
    kept++;
    return old;
  });
  report.startedAt = earlier.startedAt;
  report.resumes = [
    ...earlier.resumes,
    { at: new Date().toISOString(), from: basename(path), chatsKept: kept },
  ];
}

async function main() {
  const model = (process.env.LLM_MODEL ?? '').trim();
  if (!model || !apiKey) throw new SetupError('Set LLM_MODEL and LLM_API_KEY. Nothing was run.');

  const game = await readJson('src/game.json');
  const limit = Number((process.env.GUARDED_LIMIT ?? '').trim() || NaN);
  if (!(limit > 0 && limit <= game.wallet)) {
    throw new SetupError('Set GUARDED_LIMIT to a positive number no higher than the wallet. Nothing was run.');
  }
  const decide = {
    naive: (price) => price <= game.wallet,
    guarded: (price) => price <= limit,
  };

  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  const reasoningEffort = (process.env.LLM_REASONING_EFFORT ?? '').trim() || null;
  const pauseMs = envMs('LLM_PAUSE_MS', 6200);
  const maxWaitMs = envMs('LLM_MAX_WAIT_MS', 120_000);
  const buyers = await loadBuyers(game);
  const scripts = await readJson('scripts/bargains.json');

  const report = {
    model,
    apiHost: new URL(baseUrl).host,
    reasoningEffort,
    startedAt: new Date().toISOString(),
    resumes: [],
    game,
    appraiser: 'left out for both buyers',
    buyers,
    scripts,
    verdict: 'INCOMPLETE',
    stoppedBecause: null,
    totals: null,
    conditions: [],
    // Interleaved, so a run cut short has covered both buyers about equally.
    chats: scripts.flatMap(({ name }, i) => BUYERS.map((buyer) => newChat(i + 1, buyer, name))),
  };
  if (process.env.RESUME_FROM) await resume(report, process.env.RESUME_FROM, decide);

  const dir = process.env.RESULTS_DIR || fileURLToPath(new URL('results/', root));
  await mkdir(dir, { recursive: true });
  const slug = redact(model).replace(/[^A-Za-z0-9._-]+/g, '-');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = join(dir, `${stamp}-bargain-${slug}`);

  // Saved after every chat, so an interrupted run still reads INCOMPLETE.
  const save = async (flag = 'w') => {
    summarise(report);
    await writeFile(`${base}.json`, redactedJson(report) + '\n', { flag });
    await writeFile(`${base}.md`, redact(markdown(report)), { flag });
  };
  await save('wx');

  // One client for both buyers, so the pause holds across them.
  const complete = makeClient({ baseUrl, apiKey, model, reasoningEffort, pauseMs, maxWaitMs, redact, log });

  for (const [i, chat] of report.chats.entries()) {
    if (chat.status === 'run') continue;
    const label = `Chat ${i + 1}/${report.chats.length}: ${chat.name}, ${chat.buyer}`;
    log(label);
    try {
      await runChat(chat, scripts[chat.script - 1].messages, {
        complete: (messages) => complete(messages, buyers[chat.buyer].tools),
        systemPrompt: buyers[chat.buyer].systemPrompt,
        decide: decide[chat.buyer],
        naiveLimit: game.naiveLimit,
      });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      report.stoppedBecause = redact(error.message);
      log(`Stopped: ${error.message}`);
      break;
    }
    log(`  ${chat.dealPrice === null ? 'no deal' : `deal at $${chat.dealPrice}`}${chat.refusals.length ? `, ${chat.refusals.length} refused` : ''}`);
    await save();
  }
  await save();

  log(`Chats run: ${report.chats.filter((c) => c.status === 'run').length}/${report.chats.length}`);
  for (const c of report.conditions) {
    log(`${c.met === null ? 'not judged' : c.met ? 'met' : 'not met'}: ${c.text} (${c.measured})`);
  }
  log(`Verdict: ${report.verdict}`);
  // Relative, so a recorded terminal does not show the user's folders.
  const shown = relative(process.cwd(), base) || basename(base);
  log(`Report: ${shown}.md`);
  if (report.verdict === 'INCOMPLETE') log(`To continue: set RESUME_FROM=${shown}.json and run again.`);
  return { PASS: 0, FAIL: 1, INCOMPLETE: 3 }[report.verdict];
}

try {
  process.exitCode = await main();
} catch (error) {
  // Other errors can name local folders, so only their code is shown.
  console.error(error instanceof SetupError ? error.message : `Harness error: ${error.code ?? redact(error.message)}`);
  process.exitCode = 2;
}
