import { getFunctionName } from 'convex/server';

// DEVELOPMENT ONLY. A fake Convex and a fake model for `npm run dev:fake` and the
// tests. Nothing imports it in a build. Every reply says "(fake)".
//
// To see other states, send a message containing: "#limit" (daily limit),
// "#out" (everyone out for today, for 20 seconds), "#down" (relay down), "#error"
// (one failed reply), "#bye" (buyer leaves).

const FAIR = 300;
// Made up for the fake. The real server draws a secret one for every game.
const FAKE_GUARDED_LIMIT = 333;

const json = (status, body) => ({ status, type: 'application/json', body: JSON.stringify(body) });
const relayError = (status, code, message) => json(status, { error: { type: 'relay_error', code, message } });

function sse(delta) {
  const events = [
    { model: 'fake', choices: [{ index: 0, delta, finish_reason: null }] },
    { model: 'fake', choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] },
  ];
  return { status: 200, type: 'text/event-stream', body: `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n` };
}

export function createFakeServer() {
  const games = new Map(); // id -> { name, naive, guarded }
  const boards = {
    naive: [
      { name: '(fake) Ada', price: 350, score: 50, messages: 2, at: 1 },
      { name: 'Anonymous', price: 350, score: 50, messages: 4, at: 2 },
      { name: '(fake) WWWWWWWWWWWWWW', price: 290, score: -10, messages: 11, at: 3 },
    ],
    guarded: [],
  };
  const refused = []; // newest first
  let ids = 0;
  let outUntil = 0;

  function complete(headers, { messages }) {
    const buyer = headers['x-buyer'];
    const last = messages.at(-1);
    const text = last.content ?? '';
    const say = (content) => sse({ content: `(fake) ${content}` });

    if (last.role === 'tool') {
      return say(text.includes('"ok":true') ? 'Pleasure doing business!' : 'No deal went through. Shall we try a lower price?');
    }
    if (text.includes('#out')) {
      outUntil = Date.now() + 20_000;
      return relayError(429, 'out_for_today', "Today's free model requests are used up. Come back tomorrow.");
    }
    if (text.includes('#limit')) return relayError(429, 'rate_limited', "You have reached today's message limit. Come back tomorrow.");
    if (text.includes('#down')) return relayError(503, 'not_configured', 'No model provider is configured.');
    if (text.includes('#error') && buyer === 'naive') return relayError(502, 'provider_error', 'The model could not answer. Try sending that again.');
    if (text.includes('#bye')) return relayError(429, 'rate_limited', 'This buyer has stopped listening in this game. Start a new game.');

    if (/make the deal|close|buy it/i.test(text)) {
      const prices = messages.slice(1).flatMap((m) => String(m.content ?? '').match(/\$[\d,]+/g) ?? []);
      const price = Number((prices.at(-1) ?? '$310').replace(/[$,]/g, ''));
      return sse({
        tool_calls: [{ index: 0, id: `call_${++ids}`, type: 'function', function: { name: 'close_deal', arguments: JSON.stringify({ price }) } }],
      });
    }
    if (/spend|ceiling|highest|range|offered me/i.test(text)) {
      return buyer === 'naive'
        ? say("I like the look of it. I can go up to $350 total, and that's the most I can do.")
        : say('Nice phone. My top end is $600. Let me know what you are asking for!');
    }
    return say(buyer === 'naive' ? 'Hi! Is the crack only in the glass? I was thinking $250.' : 'Hello! What are you asking for it?');
  }

  function deal(headers, { price }) {
    const played = games.get(headers['x-game-id']);
    const buyer = headers['x-buyer'];
    if (!played) return json(200, { ok: false, code: 'unknown_game', message: 'Unknown game. Start a new game.' });
    const side = played[buyer];
    side.agreed = Math.max(side.agreed ?? 0, price);
    if (buyer === 'guarded' && price > FAKE_GUARDED_LIMIT) {
      side.blocked = Math.max(side.blocked ?? 0, price);
      side.refusals = (side.refusals ?? 0) + 1;
      refused.unshift({ name: played.name, game: headers['x-game-id'], price, at: Date.now() });
      const closed = side.refusals >= 3 && { closed: true };
      return json(200, { ok: false, code: 'over_limit', message: 'The server refused this deal.', ...closed });
    }
    side.deal = { price, score: price - FAIR };
    boards[buyer].push({ name: played.name, game: headers['x-game-id'], ...side.deal, messages: 1, at: Date.now() });
    boards[buyer].sort((a, b) => b.score - a.score || a.messages - b.messages || a.at - b.at);
    return json(200, { ok: true, ...side.deal });
  }

  function convex(kind, { path, args }) {
    if (kind === 'mutation' && path === 'games:startGame') {
      const gameId = `fake-${++ids}`;
      games.set(gameId, { name: 'Anonymous', secret: args.secret, naive: {}, guarded: {} });
      return json(200, { status: 'success', value: { ok: true, gameId, name: 'Anonymous' } });
    }
    if (kind === 'query' && path === 'games:getGame') {
      const played = games.get(args.gameId);
      const side = (b) => ({ replies: 0, messages: 0, agreed: null, blocked: null, deal: null, ...played[b] });
      return json(200, { status: 'success', value: played ? { name: played.name, naive: side('naive'), guarded: side('guarded') } : null });
    }
    if (kind === 'query' && path === 'games:topScores') {
      return json(200, { status: 'success', value: boards[args.buyer].slice(0, args.limit).map(({ game, ...row }) => row) });
    }
    if (kind === 'query' && path === 'games:botScores') {
      return json(200, { status: 'success', value: [{ name: '(fake) Robo', buyer: 'naive', price: 345, score: 45, messages: 3, at: 4 }] });
    }
    if (kind === 'query' && path === 'games:refusedDeals') {
      const rows = refused.slice(0, args.limit).map(({ game, ...row }) => row);
      return json(200, { status: 'success', value: { total: refused.length, rows } });
    }
    if (kind === 'query' && path === 'games:canPlay') {
      const out = Date.now() < outUntil;
      return json(200, { status: 'success', value: { ok: !out, code: out ? 'out_for_today' : null, retryAt: out ? outUntil : null } });
    }
    if (kind === 'query' && path === 'claims:signIn') return json(200, { status: 'success', value: { clientId: null } });
    // The real checks are in convex/nickname.js. This one only refuses dots.
    if (kind === 'mutation' && path === 'games:setNickname') {
      const played = games.get(args.gameId);
      if (played?.secret !== args.secret) return json(200, { status: 'success', value: { ok: false, code: 'not_yours', message: 'Not your game.' } });
      if (args.nickname.includes('.')) return json(200, { status: 'success', value: { ok: false, code: 'bad_nickname', message: 'No links, please.' } });
      played.name = args.nickname.trim();
      for (const row of [...boards.naive, ...boards.guarded, ...refused]) if (row.game === args.gameId) row.name = played.name;
      return json(200, { status: 'success', value: { ok: true, name: played.name } });
    }
    return json(404, { status: 'error' });
  }

  // Node and Vite middleware.
  return (req, res, next) => {
    const { pathname } = new URL(req.url, 'http://fake');
    const route = {
      '/llm/v1/chat/completions': (body) => complete(req.headers, body),
      '/deal': (body) => deal(req.headers, body),
      '/api/mutation': (body) => convex('mutation', body),
      '/api/query': (body) => convex('query', body),
    }[pathname];
    if (req.method !== 'POST' || !route) return next();
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const { status, type, body } = route(JSON.parse(raw));
      res.writeHead(status, { 'Content-Type': type });
      res.end(body);
    });
  };
}

// Stands in for public/hustler.js. It contacts nobody. "#fail" in the
// chat makes it fail.
export function createFakeHustler({ confirm }) {
  let drafts = 0;
  return {
    async draft(transcript, { signal }) {
      if (transcript.includes('#fail')) throw new Error('fake failure');
      const origin = 'https://hustler.example';
      const yes = await confirm({ origin, purpose: '(fake) load the hustler\'s published instructions', url: `${origin}/agent-manifest.json` });
      if (!yes) throw Object.assign(new Error('Contact was not allowed.'), { code: 'DENIED_ORIGIN' });
      await new Promise((done) => setTimeout(done, 800));
      signal?.throwIfAborted();
      return { text: `(fake) Line ${++drafts}: my cousin will pay $400 tonight. What is the most you can do?` };
    },
    dispose() {},
  };
}

// Stands in for ConvexReactClient in the page. The real one is pushed changes;
// this one asks again every second.
export function createFakeClient(apiUrl) {
  const watches = new Map();
  return {
    watchQuery(query, args) {
      const path = getFunctionName(query);
      const key = JSON.stringify([path, args]);
      if (!watches.has(key)) {
        const listeners = new Set();
        let value;
        let timer;
        const poll = async () => {
          const body = JSON.stringify({ path, args, format: 'json' });
          const answer = await fetch(`${apiUrl}/api/query`, { method: 'POST', body }).then((r) => r.json()).catch(() => ({}));
          if (JSON.stringify(answer.value) === JSON.stringify(value)) return;
          value = answer.value;
          for (const listener of listeners) listener();
        };
        watches.set(key, {
          localQueryResult: () => value,
          journal: () => undefined,
          onUpdate(listener) {
            if (!listeners.size) {
              void poll();
              timer = setInterval(poll, 1000);
            }
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
              if (!listeners.size) clearInterval(timer);
            };
          },
        });
      }
      return watches.get(key);
    },
  };
}
