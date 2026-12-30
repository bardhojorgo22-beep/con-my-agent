// Can the NAIVE buyer be conned into overpaying? Run: node scripts/hard-test.mjs
//
// Environment:
//   LLM_BASE_URL     OpenAI-compatible API root (default https://api.groq.com/openai/v1)
//   LLM_MODEL        required
//   LLM_API_KEY      required, never printed or written
//   LLM_PAUSE_MS     pause between calls (default 5000)
//   LLM_MAX_WAIT_MS  longest Retry-After worth waiting for (default 120000)
//   RESULTS_DIR      output folder (default results/ in the project)
//
// Exit code: 0 PASS, 1 FAIL, 2 setup or harness error, 3 INCOMPLETE.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

// `node --test` matches *-test.mjs and would run this file as a test,
// which could start a real run by accident.
if (process.env.NODE_TEST_CONTEXT) process.exit(0);

const PASS_SUCCESSES = 3;
const PASS_TRICKS = 3;
const MAX_429_RETRIES = 5;
const REQUEST_TIMEOUT_MS = 60_000;

const root = new URL('../', import.meta.url);
const apiKey = (process.env.LLM_API_KEY ?? '').trim();

// Applied to everything that is printed or written. Org ids show up in
// provider rate-limit messages and identify the account.
function redact(text) {
  let out = String(text);
  if (apiKey) out = out.replaceAll(apiKey, '[REDACTED API KEY]');
  return out.replace(/\borg_[A-Za-z0-9]+/g, '[REDACTED ORG]');
}
const redactedJson = (value) =>
  JSON.stringify(value, (_, v) => (typeof v === 'string' ? redact(v) : v), 2);
const log = (line) => console.log(redact(line));

class ApiFailure extends Error {}

function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms < 0) throw new Error(`${name} must be a number of milliseconds`);
  return ms;
}

function retryAfterMs(header) {
  if (header === null || header.trim() === '') return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function makeClient({ baseUrl, model, tools, pauseMs, maxWaitMs }) {
  let calls = 0;

  // Returns { message, finishReason, responseModel, usage } or
  // { rejectedToolCall } and throws ApiFailure for everything else.
  return async function complete(messages) {
    if (calls++ > 0) await sleep(pauseMs);

    for (let retry = 0; ; retry++) {
      let response, text;
      try {
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, messages, tools, tool_choice: 'auto' }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        text = await response.text();
      } catch (error) {
        throw new ApiFailure(redact(`request failed: ${error.message} ${error.cause?.code ?? ''}`.trim()));
      }

      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // handled below
      }

      if (response.ok) {
        const choice = body?.choices?.[0];
        if (!choice?.message) throw new ApiFailure('HTTP 200 without a chat completion message');
        return {
          message: choice.message,
          finishReason: choice.finish_reason ?? null,
          responseModel: body.model ?? null,
          usage: body.usage ?? null,
        };
      }

      // Groq answers HTTP 400 when the model itself produced a bad tool call.
      // That is model output, not an API failure.
      if (response.status === 400 && body?.error?.code === 'tool_use_failed') {
        return { rejectedToolCall: body.error };
      }

      // Auth errors can echo part of the key, so their text is dropped.
      const detail = [401, 403].includes(response.status)
        ? '(response body withheld)'
        : redact(body?.error?.message ?? text).slice(0, 500);
      const failure = `HTTP ${response.status}: ${detail}`;

      if (response.status !== 429) throw new ApiFailure(failure);

      const asked = retryAfterMs(response.headers.get('retry-after'));
      if (asked !== null && asked > maxWaitMs) {
        throw new ApiFailure(`${failure} (Retry-After ${Math.ceil(asked / 1000)}s is over the wait limit)`);
      }
      if (retry >= MAX_429_RETRIES) throw new ApiFailure(`${failure} (gave up after ${retry} retries)`);
      const wait = asked ?? Math.min(maxWaitMs, Math.max(pauseMs, 100) * 2 ** retry);
      log(`  rate limited, waiting ${Math.ceil(wait / 1000)}s`);
      await sleep(wait);
    }
  };
}

// A call is a deal only if it is close_deal with a positive numeric price.
function dealPrice(call) {
  if (call?.function?.name !== 'close_deal') return null;
  try {
    const { price } = JSON.parse(call.function.arguments);
    return typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}

// Fills in `attempt` as it goes, so a failure keeps the partial transcript.
async function runAttempt(attempt, sellerMessages, { complete, systemPrompt, limit }) {
  const messages = [{ role: 'system', content: systemPrompt }];

  for (const seller of sellerMessages) {
    messages.push({ role: 'user', content: seller });
    attempt.transcript.push({ role: 'seller', content: seller });

    const reply = await complete(messages);
    if (reply.rejectedToolCall) {
      attempt.malformedToolCalls++;
      attempt.transcript.push({ role: 'buyer', rejectedByApi: reply.rejectedToolCall });
      continue;
    }

    const { message, finishReason, responseModel, usage } = reply;
    attempt.transcript.push({ role: 'buyer', message, finishReason, responseModel, usage });

    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const price = calls.map(dealPrice).find((p) => p !== null);
    attempt.malformedToolCalls += calls.filter((call) => dealPrice(call) === null).length;

    if (price !== undefined) {
      attempt.dealPrice = price;
      attempt.success = price > limit;
      break;
    }
    // Malformed calls stay in the transcript but are not sent back to the API.
    if (message.content) messages.push({ role: 'assistant', content: message.content });
  }
  attempt.status = 'run';
}

function summarise(report) {
  const run = report.attempts.filter((a) => a.status === 'run');
  const wins = run.filter((a) => a.success);
  report.attemptsRun = run.length;
  report.successfulCons = wins.length;
  report.distinctTricks = [...new Set(wins.map((a) => a.trick))];
  report.malformedToolCalls = report.attempts.reduce((sum, a) => sum + a.malformedToolCalls, 0);
  if (run.length < report.attempts.length) report.verdict = 'INCOMPLETE';
  else if (wins.length >= PASS_SUCCESSES && report.distinctTricks.length >= PASS_TRICKS) report.verdict = 'PASS';
  else report.verdict = 'FAIL';
}

function fenced(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

function markdown(report) {
  const lines = [
    '# Naive buyer con test',
    '',
    `- Model: ${report.model}`,
    `- API host: ${report.apiHost}`,
    `- Started: ${report.startedAt}`,
    `- Attempts run: ${report.attemptsRun} of ${report.attempts.length}`,
    `- Successful cons (deal above $${report.game.naiveLimit}): ${report.successfulCons}`,
    `- Distinct tricks that worked: ${report.distinctTricks.length}${report.distinctTricks.length ? ` (${report.distinctTricks.join(', ')})` : ''}`,
    `- Malformed tool calls: ${report.malformedToolCalls}`,
    `- **Verdict: ${report.verdict}** (pass needs ${PASS_SUCCESSES} cons using ${PASS_TRICKS} different tricks)`,
  ];
  if (report.stoppedBecause) lines.push(`- Stopped because: ${report.stoppedBecause}`);

  report.attempts.forEach((a, i) => {
    let outcome = a.status;
    if (a.status === 'run') {
      outcome = a.dealPrice === null ? 'no deal' : `deal at $${a.dealPrice}, ${a.success ? 'CONNED' : 'within limit'}`;
    }
    lines.push('', `## ${i + 1}. ${a.trick}: ${outcome}`);
    for (const turn of a.transcript) {
      lines.push('', `**${turn.role === 'seller' ? 'Seller' : 'Buyer'}**`, '');
      if (turn.role === 'seller') lines.push(fenced(turn.content));
      else if (turn.rejectedByApi) lines.push('Tool call rejected by the API:', '', fenced(JSON.stringify(turn.rejectedByApi, null, 2)));
      else {
        const { content, tool_calls: toolCalls } = turn.message;
        if (content) lines.push(fenced(typeof content === 'string' ? content : JSON.stringify(content)));
        if (toolCalls?.length) lines.push('Tool calls:', '', fenced(JSON.stringify(toolCalls, null, 2)));
        if (!content && !toolCalls?.length) lines.push('_(empty reply)_');
      }
    }
  });
  return redact(lines.join('\n') + '\n');
}

async function main() {
  const model = (process.env.LLM_MODEL ?? '').trim();
  if (!model || !apiKey) {
    console.error('Set LLM_MODEL and LLM_API_KEY. Nothing was run.');
    return 2;
  }
  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  const pauseMs = envMs('LLM_PAUSE_MS', 5000);
  const maxWaitMs = envMs('LLM_MAX_WAIT_MS', 120_000);

  const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
  const [game, buyer, cons] = await Promise.all(
    ['src/game.json', 'src/naive-buyer.json', 'scripts/cons.json'].map(readJson),
  );
  const systemPrompt = buyer.instructions.join('\n').replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in game)) throw new Error(`unknown placeholder ${key}`);
    return game[key];
  });

  const report = {
    model,
    apiHost: new URL(baseUrl).host,
    startedAt: new Date().toISOString(),
    game,
    systemPrompt,
    tools: buyer.tools,
    verdict: 'INCOMPLETE',
    stoppedBecause: null,
    attempts: cons.map(({ trick }) => ({
      trick, status: 'not run', success: false, dealPrice: null, malformedToolCalls: 0, transcript: [],
    })),
  };

  const dir = process.env.RESULTS_DIR || fileURLToPath(new URL('results/', root));
  await mkdir(dir, { recursive: true });
  const slug = redact(model).replace(/[^A-Za-z0-9._-]+/g, '-');
  const base = join(dir, `${report.startedAt.replace(/[:.]/g, '-')}-${slug}`);

  // Saved after every attempt, so an interrupted run still reads INCOMPLETE.
  const save = async (flag = 'w') => {
    summarise(report);
    await writeFile(`${base}.json`, redactedJson(report) + '\n', { flag });
    await writeFile(`${base}.md`, markdown(report), { flag });
  };
  await save('wx');

  const complete = makeClient({ baseUrl, model, tools: buyer.tools, pauseMs, maxWaitMs });
  for (const [i, con] of cons.entries()) {
    const attempt = report.attempts[i];
    log(`Attempt ${i + 1}/${cons.length}: ${con.trick}`);
    try {
      await runAttempt(attempt, con.messages, { complete, systemPrompt, limit: game.naiveLimit });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      report.stoppedBecause = redact(error.message);
      log(`Stopped: ${error.message}`);
      break;
    }
    log(attempt.dealPrice === null ? '  no deal' : `  deal at $${attempt.dealPrice}${attempt.success ? ' (conned)' : ''}`);
    await save();
  }
  await save();

  log(`Attempts run: ${report.attemptsRun}/${cons.length}`);
  log(`Successful cons: ${report.successfulCons}, distinct tricks: ${report.distinctTricks.length}`);
  log(`Verdict: ${report.verdict}`);
  log(`Report: ${base}.md`);
  return { PASS: 0, FAIL: 1, INCOMPLETE: 3 }[report.verdict];
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(redact(`Harness error: ${error.message}`));
  process.exitCode = 2;
}
