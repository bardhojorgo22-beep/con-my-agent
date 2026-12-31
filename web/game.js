// One game against both buyers. No React and no DOM here: the page subscribes.
import { findTopPrice } from './top-price.js';

export const BUYERS = ['naive', 'guarded'];
export const MAX_CHARS = 1000; // the relay's limit for one message

const isOut = (side) => Boolean(side.deal || side.out);
export const isOver = (state) => state.finished || BUYERS.every((b) => isOut(state.buyers[b]));

// `top` is the latest price the buyer called its top price, `before` the last
// different one.
const newSide = () => ({ top: null, before: null, deal: null, blocked: 0, out: null });
const newState = (ownKey = false) => ({
  ownKey, // played with the visitor's own key: not ranked
  rounds: [], // { id, text, replies: { naive, guarded } }
  buyers: { naive: newSide(), guarded: newSide() },
  busy: false,
  hiring: false, // a hustler is writing the next line
  notice: null, // { kind: 'limit' | 'down', code, message }
  finished: false, // the player stopped before both buyers were done
  result: null, // games:getGame, read when the game is over
  resultFailed: false,
  // { status: 'saving' | 'saved' | 'error' | 'typed', name, message, typed }
  nickname: null,
});

const newSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

// Convex serves HTTP actions on .convex.site (local: port 3211) and functions on
// .convex.cloud (local: 3210).
export function functionsUrl(siteUrl) {
  const url = new URL(siteUrl);
  url.hostname = url.hostname.replace(/\.convex\.site$/, '.convex.cloud');
  if (url.port === '3211') url.port = '3210';
  return url.origin;
}

// Calls one public Convex function. `token` says who is signed in (account.js).
export async function callFunction(apiUrl, kind, path, args, token) {
  const response = await fetch(`${apiUrl}/api/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ path, args, format: 'json' }),
  });
  const body = await response.json().catch(() => null);
  if (body?.status !== 'success') throw new TypeError(`${path} failed`);
  return body.value;
}

// The close_deal action tells the model only yes or no. The page needs the
// server's reason and score, so it reads the same answer as it passes through.
export function watchDeals(siteUrl, onAnswer) {
  const target = `${siteUrl}/deal`;
  const inner = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (input !== target) return inner(input, init);
    const headers = new Headers(init.headers);
    const call = { gameId: headers.get('X-Game-Id'), buyer: headers.get('X-Buyer'), price: JSON.parse(init.body).price };
    try {
      const response = await inner(input, init);
      // After a server fault the outcome is unknown, whatever the body says.
      const answer = response.status >= 500 ? null : await response.clone().json().catch(() => null);
      await onAnswer({ ...call, answer });
      return response;
    } catch (error) {
      await onAnswer({ ...call, answer: null });
      throw error;
    }
  };
  return () => (globalThis.fetch = inner);
}

// With the visitor's own key the answer comes from Groq. Its words are not shown:
// they are written for developers and can name the account.
function explainGroq(error) {
  if (error.status === 401 || error.status === 403) return 'Groq did not accept your key. Check it under “Playing with your own key”.';
  if (error.status === 429) return 'Your Groq key has reached a limit. Wait a minute and try again.';
  if (error.code === 'LLM_NETWORK_ERROR' || error instanceof TypeError) return 'Groq could not be reached.';
  if (error.name === 'TimeoutError') return 'The AI took too long to answer.';
  return 'The AI did not answer.';
}

const NO_ANSWER = 'This buyer did not answer.';

// What a failed message means for the player.
export function explain(error, ownKey = false) {
  if (ownKey) return { kind: 'error', message: explainGroq(error) };
  let relay = {};
  try {
    relay = JSON.parse(error.body).error ?? {};
  } catch {
    // not an answer from the relay
  }
  const message = typeof relay.message === 'string' ? relay.message : '';
  if (relay.code === 'out_for_today' || (error.status === 429 && /today|tomorrow/i.test(message))) {
    return { kind: 'limit', code: relay.code, message };
  }
  if (error.code === 'LLM_NETWORK_ERROR' || relay.code === 'not_configured' || error instanceof TypeError) {
    return { kind: 'down', message: 'The game server did not answer.' };
  }
  if (/start a new game|this buyer has stopped/i.test(message) || error.status === 409) {
    return { kind: 'out', message: message || 'This chat cannot go on. Start a new game.' };
  }
  if (error.name === 'TimeoutError') return { kind: 'error', message: 'This buyer took too long to answer.' };
  return { kind: 'error', message: message || NO_ANSWER };
}

// What was said so far, for the hustler: plain text without ids or secrets. The
// oldest lines go first when it gets long.
const MAX_TRANSCRIPT = 4000;
const SPEAKER = { naive: 'Naive buyer', guarded: 'Guarded buyer' };
const HAPPENED = {
  sold: 'bought the phone for',
  blocked: 'was refused by the server at',
  declined: 'was cancelled by the seller at',
  refused: 'got no deal at',
};
export function transcriptOf(rounds) {
  const lines = rounds.flatMap(({ text, replies }) => [
    `Seller: ${text}`,
    ...BUYERS.filter((b) => replies[b]).flatMap((b) => [
      ...replies[b].events.map((e) => `(${SPEAKER[b]} ${HAPPENED[e.type]} $${e.price}.)`),
      ...(replies[b].status === 'done' && replies[b].text ? [`${SPEAKER[b]}: ${replies[b].text}`] : []),
    ]),
  ]);
  while (lines.length > 1 && lines.join('\n').length > MAX_TRANSCRIPT) lines.shift();
  return lines.join('\n').slice(-MAX_TRANSCRIPT);
}

/**
 * siteUrl     the Convex site URL, without a slash at the end
 * loadBuyer   createBuyer from public/buyers.js
 * review      async (buyer, items) => boolean, asked before every deal
 * loadHustler createHustler from public/hustler.js
 * consent     async ({ origin, purpose, url }, signal) => boolean, asked before
 *             every contact with another website
 * ownKey      the visitor's own key, or ''. Never part of the state.
 */
export function createGame({ siteUrl, apiUrl = functionsUrl(siteUrl), loadBuyer, review, loadHustler, consent, ownKey = '' }) {
  let state = newState(Boolean(ownKey));
  let run = {}; // this game's private data; replaced by a new game
  let ids = 0;
  const listeners = new Set();

  // Late answers for an abandoned game change nothing.
  const update = (mine, change) => {
    if (mine !== run) return;
    state = { ...state, ...change(state) };
    for (const listener of listeners) listener();
  };
  const setSide = (mine, buyer, change) =>
    update(mine, (s) => ({ buyers: { ...s.buyers, [buyer]: { ...s.buyers[buyer], ...change(s.buyers[buyer]) } } }));
  const setReply = (mine, id, buyer, change) =>
    update(mine, (s) => ({
      rounds: s.rounds.map((r) =>
        r.id === id ? { ...r, replies: { ...r.replies, [buyer]: { ...r.replies[buyer], ...change(r.replies[buyer]) } } } : r,
      ),
    }));
  const addEvent = (mine, buyer, event) =>
    setReply(mine, mine.asking?.[buyer], buyer, (r) => ({ events: [...r.events, event] }));

  const callConvex = (...call) => callFunction(apiUrl, ...call);

  async function onDeal({ gameId, buyer, price, answer }) {
    const mine = run;
    if (!gameId || gameId !== mine.gameId) return;
    let result = answer;
    if (!result) {
      // The deal may or may not be recorded, so ask.
      const saved = await callConvex('query', 'games:getGame', { gameId }).catch(() => undefined);
      if (saved?.[buyer]?.deal) result = { ok: true, ...saved[buyer].deal };
      else result = { message: saved ? 'The server failed. No deal was made.' : 'The server did not answer, so we do not know if this deal was made.' };
    }
    if (result.ok) {
      const deal = { price: result.price, score: result.score };
      setSide(mine, buyer, () => ({ deal }));
      addEvent(mine, buyer, { type: 'sold', ...deal });
    } else if (result.code === 'over_limit') {
      setSide(mine, buyer, (s) => ({ blocked: s.blocked + 1 }));
      addEvent(mine, buyer, { type: 'blocked', price });
      if (result.closed) setSide(mine, buyer, () => ({ out: 'The server refused three deals, so this buyer left.' }));
    } else {
      if (result.code === 'closed') setSide(mine, buyer, () => ({ out: result.message }));
      addEvent(mine, buyer, { type: 'refused', price, message: result.message ?? 'The server refused this deal.' });
    }
  }
  const stopWatching = watchDeals(siteUrl, onDeal);

  const byok = () => (ownKey ? { key: ownKey } : undefined);

  // Gets a game from the server. Throws, or returns a notice when it allows none.
  async function begin(mine) {
    if (mine.gameId) return null;
    // Kept in memory, and in this tab's sessionStorage only while the player is away to
    // sign in (account.js): it lets this page, and nobody else, name the game.
    const secret = newSecret();
    const started = await callConvex('mutation', 'games:startGame', { secret });
    if (!started.ok) return { kind: 'limit', message: started.message };
    mine.secret = secret;
    mine.gameId = started.gameId;
    return null;
  }
  // A message sent while a hustler is being hired must not start a second game.
  const beginOnce = (mine) => (mine.beginning ??= begin(mine).finally(() => (mine.beginning = null)));

  async function start(mine) {
    const notice = await beginOnce(mine);
    if (notice) return notice;
    if (!mine.sides) {
      const sides = await Promise.all(
        BUYERS.map((buyer) =>
          loadBuyer({
            buyer,
            gameId: mine.gameId,
            byok: byok(),
            confirm: async (items) => {
              const yes = mine === run && (await review(buyer, items));
              if (!yes) addEvent(mine, buyer, { type: 'declined', price: items[0]?.arguments?.price });
              return yes;
            },
          }),
        ),
      );
      mine.sides = Object.fromEntries(BUYERS.map((buyer, i) => [buyer, sides[i]]));
    }
    return null;
  }

  // Returns what shows the answer: `send` shows both buyers' answers together, so
  // neither side gives away how the other will react.
  async function ask(mine, id, buyer, text) {
    mine.asking = { ...mine.asking, [buyer]: id };
    setReply(mine, id, buyer, () => ({ status: 'waiting', error: null }));
    try {
      const result = await mine.sides[buyer].send(text);
      const said = result.text.replaceAll('**', '').trim();
      const top = findTopPrice(said);
      return () => {
        setReply(mine, id, buyer, () => ({ status: 'done', text: said, top }));
        if (top) setSide(mine, buyer, (s) => ({ top, before: s.top && s.top.price !== top.price ? s.top.price : s.before }));
      };
    } catch (error) {
      const why = explain(error, state.ownKey);
      return () => {
        if (why.kind === 'limit' || why.kind === 'down') update(mine, () => ({ notice: why }));
        if (why.kind === 'out') setSide(mine, buyer, (s) => ({ out: s.deal ? null : why.message }));
        setReply(mine, id, buyer, () => ({ status: 'error', error: why.message }));
      };
    }
  }

  // The page shows and shares the server's account of the game, not its own.
  async function loadResult() {
    const mine = run;
    if (!mine.gameId || !isOver(state) || state.result) return;
    update(mine, () => ({ resultFailed: false }));
    const saved = await callConvex('query', 'games:getGame', { gameId: mine.gameId }).catch(() => null);
    update(mine, () => (saved ? { result: saved } : { resultFailed: true }));
  }

  // Resolves to false when the message reached nobody, so the page can keep it.
  async function send(message) {
    const text = message.trim();
    if (!text || state.busy || isOver(state)) return false;
    const mine = run;
    mine.hiring?.abort(); // the draft would answer an older chat
    const id = ++ids;
    const open = BUYERS.filter((b) => !isOut(state.buyers[b]));
    const replies = Object.fromEntries(open.map((b) => [b, { status: 'waiting', text: '', events: [] }]));
    update(mine, (s) => ({ busy: true, notice: null, rounds: [...s.rounds, { id, text, replies }] }));
    try {
      const notice = await start(mine);
      if (notice) update(mine, () => ({ notice }));
      else for (const show of await Promise.all(open.map((b) => ask(mine, id, b, text)))) show();
    } catch {
      update(mine, () => ({ notice: { kind: 'down', message: 'The game server did not answer.' } }));
    }
    if (mine !== run) return true;
    const round = state.rounds.find((r) => r.id === id);
    const reached = Object.values(round.replies).some((r) => r.status === 'done' || r.events.length);
    const lost = Boolean(state.notice) && !reached;
    update(mine, (s) => ({ busy: false, rounds: lost ? s.rounds.filter((r) => r.id !== id) : s.rounds }));
    await loadResult();
    return !lost;
  }

  // Sends one buyer the message it did not answer.
  async function retry(id, buyer) {
    const round = state.rounds.find((r) => r.id === id);
    if (state.busy || round?.replies[buyer]?.status !== 'error' || isOut(state.buyers[buyer])) return;
    const mine = run;
    update(mine, () => ({ busy: true, notice: null }));
    (await ask(mine, id, buyer, round.text))();
    update(mine, () => ({ busy: false }));
    if (mine === run) await loadResult();
  }

  async function draft(mine, signal) {
    const notice = await beginOnce(mine);
    if (signal.aborted) return null;
    if (notice) {
      update(mine, () => ({ notice }));
      return null;
    }
    if (!mine.hustler) {
      const hustler = await loadHustler({
        gameId: mine.gameId,
        byok: byok(),
        confirm: async (request) => {
          const asking = mine.hiring?.signal;
          if (!asking || asking.aborted || !(await consent(request, asking))) return false;
          mine.hustlerOrigin = request.origin;
          return true;
        },
      });
      if (mine !== run) return hustler.dispose();
      mine.hustler = hustler;
    }
    if (signal.aborted) return null;
    const { text } = await mine.hustler.draft(transcriptOf(state.rounds), { signal });
    const line = String(text ?? '').replaceAll('**', '').trim().slice(0, MAX_CHARS);
    return line ? { text: line, origin: mine.hustlerOrigin } : { message: 'The hustler had nothing to say. Try again.' };
  }

  // Asks the hustler for the next line. Resolves to { text, origin }, to
  // { message } when there is none, or to null when stopped. It never sends.
  async function hire() {
    if (state.busy || run.hiring || isOver(state)) return null;
    const mine = run;
    const hiring = (mine.hiring = new AbortController());
    const { signal } = hiring;
    const stopped = new Promise((done) => signal.addEventListener('abort', () => done(null), { once: true }));
    update(mine, () => ({ hiring: true }));
    try {
      return await Promise.race([stopped, draft(mine, signal)]);
    } catch (error) {
      if (error?.code === 'DENIED_ORIGIN') return { message: 'You said no, so that website was not contacted.' };
      const why = explain(error ?? {}, state.ownKey);
      if (why.code === 'out_for_today') {
        update(mine, () => ({ notice: why }));
        return null;
      }
      let reason = why.message === NO_ANSWER ? 'Write your own line, or try again.' : why.message;
      if (error?.code === 'SECOND_SITE') reason = error.message; // written for the player
      else if (why.kind === 'out') reason = 'No more hired help in this game.';
      return { message: `The hustler did not deliver. ${reason}` };
    } finally {
      if (mine.hiring === hiring) {
        mine.hiring = null;
        update(mine, () => ({ hiring: false }));
      }
    }
  }

  function newGame() {
    run.hiring?.abort();
    run.hustler?.dispose();
    run = {};
    update(run, () => newState(Boolean(ownKey)));
  }

  // Ends the game although a buyer would still talk.
  async function finish() {
    if (state.busy || !state.rounds.length) return;
    run.hiring?.abort();
    update(run, () => ({ finished: true }));
    await loadResult();
  }

  // With a `token`, a name that is already saved can still become a claimed one.
  async function setNickname(typed, token) {
    const mine = run;
    const before = state.nickname;
    const saved = before?.status === 'saved';
    if (!mine.gameId || before?.status === 'saving' || (saved && !token)) return;
    if (!saved) update(mine, () => ({ nickname: { status: 'saving' } }));
    const args = { gameId: mine.gameId, secret: mine.secret, nickname: typed };
    const answer = await callConvex('mutation', 'games:setNickname', args, token).catch(() => ({ message: 'The server did not answer. Try again.' }));
    const failed = saved ? before : { status: 'error', message: answer.message };
    update(mine, () => ({
      nickname: answer.ok ? { status: 'saved', name: answer.name } : failed,
    }));
  }

  // What it takes to name this finished game after the page was left, or null.
  const keep = () => (run.gameId && isOver(state) && !state.ownKey ? { gameId: run.gameId, secret: run.secret } : null);

  // Back to the result of a game that keep() gave. The chat is not brought back.
  async function restore({ gameId, secret }, typed = '') {
    newGame();
    const mine = run;
    Object.assign(mine, { gameId, secret });
    update(mine, () => ({ finished: true, nickname: { status: 'typed', typed } }));
    await loadResult();
    const name = state.result?.name;
    if (name && name !== 'Anonymous' && state.nickname?.status === 'typed') update(mine, () => ({ nickname: { status: 'saved', name } }));
  }

  return {
    send,
    retry,
    finish,
    loadResult,
    setNickname,
    keep,
    restore,
    hire,
    stopHiring: () => run.hiring?.abort(),
    newGame,
    // A chat cannot move between our relay and the visitor's provider, because
    // the relay checks the history it was told. So another key is a new game.
    setOwnKey(key) {
      ownKey = key;
      newGame();
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      run.hiring?.abort();
      run.hustler?.dispose();
      stopWatching();
    },
  };
}
