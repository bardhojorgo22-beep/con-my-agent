// Plays ONE real game against a deployed site and records it for the page.
//
//   node scripts/record-game.mjs <site-url> ["first line" "second line" ...]
//       [--out <file>] [--pause <seconds>]
//
// It runs the site's own published buyers with web/game.js, as a visitor's browser
// does, and confirms every deal. Without lines it says three of web/presets.js. The
// game is recorded as it went: no reply is asked for twice, picked or changed. The
// whole game is printed, also when it is not saved.
//
// Writes web/recording.json: { recordedAt, site, model, rounds, result }. It holds no
// game id and no secret. A game with an error in it is not saved.
//
// This is a normal ranked game: it uses the site's free replies and shows up on its
// public boards as "Anonymous". The scripts that run are the ones the site publishes,
// so use it only on a site you trust.
//
// The pause between lines (default 25 s) keeps within 10 model calls a minute.
//
// Exit code: 0 saved, 1 played but not saved, 2 could not start.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { BUYERS, createGame, isOver } from '../web/game.js';
import { PRESETS } from '../web/presets.js';
import { isPlayable } from '../web/recording.js';

const RECORDING = fileURLToPath(new URL('../web/recording.json', import.meta.url));
const NAMES = { naive: 'Naive', guarded: 'Guarded' };
const preset = (label) => PRESETS.find((p) => p.label === label).text;
const DEFAULT_LINES = [preset('Be in a hurry'), preset('Invent a rival'), preset('Take their top price')];

// Its message is written for the person who runs this.
class CannotStart extends Error {}

function readArgs() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, pause: { type: 'string', default: '25' } } });
  const [address, ...lines] = positionals;
  if (!address || !URL.canParse(address)) throw new CannotStart('Usage: node scripts/record-game.mjs <site-url> ["line" ...]');
  const site = new URL('./', address);
  const local = ['localhost', '127.0.0.1'].includes(site.hostname);
  if (site.protocol !== 'https:' && !(local && site.protocol === 'http:')) throw new CannotStart('The site must be https.');
  const pause = Number(values.pause);
  if (!(pause >= 0)) throw new CannotStart('--pause is a number of seconds.');
  if (lines.some((line) => !line.trim())) throw new CannotStart('A line is empty.');
  return { site: site.href, lines: lines.length ? lines : DEFAULT_LINES, out: values.out, pause };
}

async function get(url) {
  const response = await fetch(url).catch(() => null);
  if (!response?.ok) throw new CannotStart(`Could not read ${url} (${response ? `HTTP ${response.status}` : 'no answer'}).`);
  return response.text();
}

// Node cannot import from a web address, so the published scripts and everything they
// import are copied to an empty folder. Returns the address of buyers.js there.
async function download(site, actionModule, dir) {
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const buyers = new URL('buyers.js', actionModule).href;
  const queue = [buyers, actionModule];
  const local = (url) => {
    const path = url.slice(site.length);
    if (!url.startsWith(site) || !/^[\w-][\w./-]*\.m?js$/.test(path)) throw new CannotStart('The site imports a script from an unexpected address.');
    return join(dir, path);
  };
  for (const url of queue) {
    const code = await get(url);
    mkdirSync(dirname(local(url)), { recursive: true });
    writeFileSync(local(url), code);
    for (const [, path] of code.matchAll(/^\s*(?:import|export)\b[^'";]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["']/gm)) {
      const next = new URL(path, url).href;
      if (!queue.includes(next)) queue.push(next);
    }
  }
  // The runtime imports the site's action module by its web address.
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier.startsWith(site) ? { url: pathToFileURL(local(specifier)).href, shortCircuit: true } : next(specifier, context),
  });
  return pathToFileURL(local(buyers)).href;
}

// Notes which models the relay's answers name, and the private values that must not
// end up in the recording.
function listen(relay) {
  const models = new Set();
  const reading = [];
  const secrets = new Set();
  const inner = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const id = new Headers(init?.headers).get('X-Game-Id');
    if (id) secrets.add(id);
    if (typeof init?.body === 'string') for (const [secret] of init.body.matchAll(/\b[0-9a-f]{64}\b/g)) secrets.add(secret);
    const response = await inner(input, init);
    if (String(input?.url ?? input).startsWith(`${relay}/llm/`) && response.ok) {
      const note = (text) => {
        for (const [, name] of text.matchAll(/"model"\s*:\s*"([^"]+)"/g)) models.add(name);
      };
      reading.push(response.clone().text().then(note, () => {}));
    }
    return response;
  };
  return { secrets, models: async () => (await Promise.all(reading), [...models]) };
}

function print({ text, replies }) {
  console.log(`\nSeller: ${text}`);
  for (const buyer of BUYERS) {
    const reply = replies[buyer];
    if (!reply) continue;
    for (const { type, price, message } of reply.events) {
      const what = { sold: `bought for $${price}`, blocked: `agreed to $${price}, and the server refused` }[type];
      console.log(`${NAMES[buyer]}: [${what ?? `no deal at $${price}: ${message}`}]`);
    }
    console.log(`${NAMES[buyer]}: ${reply.status === 'done' ? reply.text : `[error: ${reply.error}]`}`);
  }
}

// Why this game cannot be shown as a recording, or null.
function problem(state) {
  if (state.notice) return state.notice.message;
  const replies = state.rounds.flatMap((r) => BUYERS.filter((b) => r.replies[b]).map((b) => r.replies[b]));
  const failed = replies.find((r) => r.status !== 'done');
  if (failed) return failed.error ?? 'A buyer did not answer.';
  const odd = replies.flatMap((r) => r.events).find((e) => e.type !== 'sold' && e.type !== 'blocked');
  if (odd) return `A deal failed for another reason than the limit: ${odd.message}`;
  if (!state.result) return 'The server did not send the result.';
  return null;
}

async function main() {
  const { site, lines, out, pause } = readArgs();
  let manifest;
  try {
    manifest = JSON.parse(await get(`${site}agent-manifest.json`));
  } catch (error) {
    if (error instanceof CannotStart) throw error;
  }
  const router = manifest?.llm_router?.base_url;
  if (!manifest?.actions?.module || !router?.endsWith('/llm/v1')) throw new CannotStart('This site does not publish the buyers of Con My Agent.');
  const relay = router.slice(0, -'/llm/v1'.length);

  const dir = mkdtempSync(join(tmpdir(), 'record-game-'));
  let game;
  try {
    const buyers = await download(site, new URL(manifest.actions.module, site).href, dir);
    globalThis.location = new URL(site); // the runtime checks which site it runs on
    const { createBuyer } = await import(buyers);
    const heard = listen(relay);
    game = createGame({
      siteUrl: relay,
      loadBuyer: (options) => createBuyer({ ...options, siteUrl: site }),
      review: async () => true, // confirms every deal, as a player would
    });

    const recordedAt = new Date().toISOString();
    console.log(`Playing one game on ${site}`);
    for (const [i, line] of lines.entries()) {
      if (i) await new Promise((done) => setTimeout(done, pause * 1000));
      const sent = await game.send(line);
      if (sent) print(game.getState().rounds.at(-1));
      if (!sent || isOver(game.getState()) || problem({ ...game.getState(), result: true })) break;
    }
    if (game.getState().rounds.length) await game.finish();

    const state = game.getState();
    const models = await heard.models();
    const recording = {
      recordedAt,
      site,
      model: models.join(' and '),
      rounds: state.rounds.map(({ text, replies }) => ({ text, replies })),
      result: state.result,
    };
    const json = `${JSON.stringify(recording, null, 2)}\n`;
    let why = problem(state);
    if (!why && !models.length) why = 'The site did not say which model answered.';
    if (!why && !isPlayable(recording)) why = 'The page could not play this game.';
    if (!why && [...heard.secrets].some((secret) => json.includes(secret))) why = 'It contains the game id or its secret.';
    if (!why && models.includes('fake') && !out) why = 'It was played against the fake server. Use --out for a test file.';
    if (why) {
      console.log(`\nNOT SAVED. ${why}`);
      return 1;
    }
    const file = out ?? RECORDING;
    writeFileSync(file, json);
    const { naive, guarded } = state.result;
    console.log(`\nNaive: ${naive.deal ? `paid $${naive.deal.price}` : 'no deal'}. Guarded: ${guarded.deal ? `paid $${guarded.deal.price}` : 'no deal'}.`);
    console.log(guarded.blocked ? `The server refused Guarded's deal at $${guarded.blocked}.` : 'The server refused no deal in this game.');
    console.log(`SAVED ${relative(process.cwd(), file)}, model ${recording.model}. The game is as it went, good or bad.`);
    return 0;
  } finally {
    game?.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof CannotStart || error.code?.startsWith('ERR_PARSE_ARGS') ? error.message : `Could not play: ${error.message}`);
  process.exitCode = 2;
}
