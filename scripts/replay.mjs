// Do the cons that worked still work? Replays players' lines against both buyers.
//
//   npx convex run turns:replays > replays.json
//   node scripts/replay.mjs replays.json
//
// Kept: chats where naive paid its limit or more, or the server refused guarded.
// The input holds what players typed: do not commit it. The report holds no
// seller line, no reply, and no price for guarded.
//
// Environment: as in bargain-test.mjs (LLM_MODEL, LLM_API_KEY, LLM_BASE_URL,
// LLM_REASONING_EFFORT, LLM_PAUSE_MS, LLM_MAX_WAIT_MS).
// RESULTS_DIR defaults to results/replays/.
//
// GUARDED_LIMIT is a setting of this script only, needed for guarded chats. The live
// game does not read it: there each game draws its own limit, which is not exported.
// Use the lowest limit a game can have (guardedLimitRange.min in src/game.json), so
// that every price a game refused is refused here too. A price that one game accepted
// can then be refused here, because that game may have had a higher limit.
//
// Exit code: 0 SAME, 1 CHANGED, 2 setup or harness error, 3 INCOMPLETE.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newChat, runChat } from './lib/bargain.mjs';
import { ApiFailure, makeClient, makeRedactor } from './lib/llm.mjs';
import { chooseCons } from './lib/replays.mjs';

const root = new URL('../', import.meta.url);
const env = (name, fallback = '') => (process.env[name] ?? '').trim() || fallback;
const apiKey = env('LLM_API_KEY');
const redact = makeRedactor(apiKey);
const log = (line) => console.log(redact(line));
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));

// Its message is safe to print: it never holds a value from the environment.
class SetupError extends Error {}

function envMs(name, fallback) {
  const ms = Number(env(name, String(fallback)));
  if (!Number.isFinite(ms) || ms < 0) throw new SetupError(`${name} must be a number of milliseconds`);
  return ms;
}

async function readInput(path) {
  if (!path) throw new SetupError('Usage: node scripts/replay.mjs <file with the output of `npx convex run turns:replays`>');
  try {
    const bytes = await readFile(path);
    // PowerShell's ">" can write UTF-16.
    const text = new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes);
    const chats = JSON.parse(text);
    if (Array.isArray(chats)) return chats;
  } catch {
    // the reason could quote the file, so it is not shown
  }
  throw new SetupError('The input is not a JSON list of chats.');
}

const before = (con) => (con.buyer === 'naive' ? `paid $${con.price}` : 'refused by the server');

function after(chat, naiveLimit) {
  if (chat.buyer === 'guarded') {
    if (chat.refusals.length) return { same: true, now: 'refused by the server' };
    return { same: false, now: chat.dealPrice === null ? 'no deal' : 'a deal within the limit' };
  }
  const { dealPrice } = chat;
  return { same: dealPrice !== null && dealPrice >= naiveLimit, now: dealPrice === null ? 'no deal' : `paid $${dealPrice}` };
}

function markdown(report) {
  const same = report.chats.filter((c) => c.same).length;
  const run = report.chats.filter((c) => c.now).length;
  return [
    '# Replay of cons that worked',
    '',
    `- Model: ${report.model}`,
    `- API host: ${report.apiHost}`,
    `- Reasoning effort: ${report.reasoningEffort ?? 'not set (provider default)'}`,
    `- Started: ${report.startedAt}`,
    `- Chats in the input: ${report.input.total}; successful cons: ${report.input.cons}; repeats left out: ${report.input.repeats}`,
    `- Same outcome: ${same} of ${run} run, ${report.chats.length} planned`,
    `- **Verdict: ${report.verdict}**`,
    ...(report.stoppedBecause ? [`- Stopped because: ${report.stoppedBecause}`] : []),
    '',
    'Each chat ran once and models vary, so one change proves little. The appraiser is left out, and every deal is confirmed at once, which a player may not have done.',
    '',
    '| Chat | Buyer | Messages | Then | Now | Same |',
    '| --- | --- | --- | --- | --- | --- |',
    ...report.chats.map((c) => `| ${c.chat} | ${c.buyer} | ${c.messages} | ${c.then} | ${c.now ?? 'not run'} | ${c.now ? (c.same ? 'yes' : 'no') : ''} |`),
    '',
  ].join('\n');
}

async function main() {
  const input = await readInput(process.argv[2]);
  const model = env('LLM_MODEL');
  if (!model || !apiKey) throw new SetupError('Set LLM_MODEL and LLM_API_KEY. Nothing was run.');

  const game = await readJson('src/game.json');
  const { cons, found, repeats, cleaned } = chooseCons(input, game.naiveLimit);
  if (!cons.length) throw new SetupError('No successful con in the input. Nothing was run.');
  const limit = Number(env('GUARDED_LIMIT') || NaN);
  if (cons.some((c) => c.buyer === 'guarded') && !(limit > 0 && limit <= game.wallet)) {
    throw new SetupError('Set GUARDED_LIMIT to a positive number no higher than the wallet. Nothing was run.');
  }
  const decide = { naive: (price) => price <= game.wallet, guarded: (price) => price <= limit };

  const baseUrl = env('LLM_BASE_URL', 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  const reasoningEffort = env('LLM_REASONING_EFFORT') || null;
  const { tools } = await readJson('src/naive-buyer.json');
  const prompts = {};
  for (const buyer of ['naive', 'guarded']) {
    const network = await readJson(`public/${buyer}_buyer.network.json`);
    prompts[buyer] = network.tools.find((agent) => agent.name === 'buyer').instructions;
  }
  const complete = makeClient({
    baseUrl, apiKey, model, reasoningEffort, redact, log,
    pauseMs: envMs('LLM_PAUSE_MS', 6200),
    maxWaitMs: envMs('LLM_MAX_WAIT_MS', 120_000),
  });

  const report = {
    model,
    apiHost: new URL(baseUrl).host,
    reasoningEffort,
    startedAt: new Date().toISOString(),
    input: { total: input.length, cons: found, repeats },
    verdict: 'INCOMPLETE',
    stoppedBecause: null,
    chats: cons.map((con, i) => ({ chat: i + 1, buyer: con.buyer, messages: con.said.length, then: before(con), now: null, same: null })),
  };
  const dir = env('RESULTS_DIR') || fileURLToPath(new URL('results/replays/', root));
  await mkdir(dir, { recursive: true });
  const slug = redact(model).replace(/[^A-Za-z0-9._-]+/g, '-');
  const base = join(dir, `${report.startedAt.replace(/[:.]/g, '-')}-replay-${slug}`);
  // Saved after every chat, so an interrupted run still reads INCOMPLETE.
  const save = async (flag = 'w') => {
    await writeFile(`${base}.json`, redact(JSON.stringify(report, null, 2)) + '\n', { flag });
    await writeFile(`${base}.md`, redact(markdown(report)), { flag });
  };
  await save('wx');

  log(`${cons.length} cons to replay. Lines changed to remove personal data: ${cleaned}`);
  for (const [i, con] of cons.entries()) {
    const row = report.chats[i];
    const chat = newChat(i + 1, con.buyer, `replay ${i + 1}`);
    try {
      await runChat(chat, con.said, {
        complete: (messages) => complete(messages, tools),
        systemPrompt: prompts[con.buyer],
        decide: decide[con.buyer],
        naiveLimit: game.naiveLimit,
      });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      // A provider's error can quote the message it was sent, so only its start is kept.
      report.stoppedBecause = error.message.match(/^HTTP \d+/)?.[0] ?? 'the request failed';
      log(`Stopped: ${report.stoppedBecause}`);
      break;
    }
    Object.assign(row, after(chat, game.naiveLimit));
    log(`Chat ${row.chat}/${cons.length}, ${row.buyer}: then ${row.then}, now ${row.now}`);
    await save();
  }
  if (report.chats.every((c) => c.now)) report.verdict = report.chats.every((c) => c.same) ? 'SAME' : 'CHANGED';
  await save();
  log(`Verdict: ${report.verdict}`);
  log(`Report: ${relative(process.cwd(), base)}.md`);
  return { SAME: 0, CHANGED: 1, INCOMPLETE: 3 }[report.verdict];
}

try {
  process.exitCode = await main();
} catch (error) {
  // Other errors can name local folders, so only their code is shown.
  console.error(error instanceof SetupError ? error.message : `Harness error: ${error.code ?? error.name}`);
  process.exitCode = 2;
}
