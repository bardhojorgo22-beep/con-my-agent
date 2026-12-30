// DEVELOPMENT ONLY. A fake Convex and a fake model for `npm run dev:fake` and the
// tests. Nothing imports it in a build. Every reply says "(fake)".
//
// To see other states, send a message containing: "#limit" (daily limit),
// "#down" (relay down), "#error" (one failed reply), "#bye" (buyer leaves).

const FAIR = 300;
// Made up for the fake. It has nothing to do with the real server's limit.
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
  const games = new Map();
  let ids = 0;

  function complete(headers, { messages }) {
    const buyer = headers['x-buyer'];
    const last = messages.at(-1);
    const text = last.content ?? '';
    const say = (content) => sse({ content: `(fake) ${content}` });

    if (last.role === 'tool') {
      return say(text.includes('"ok":true') ? 'Pleasure doing business!' : 'No deal went through. Shall we try a lower price?');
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
    const deals = games.get(headers['x-game-id']);
    const buyer = headers['x-buyer'];
    if (!deals) return json(200, { ok: false, code: 'unknown_game', message: 'Unknown game. Start a new game.' });
    if (buyer === 'guarded' && price > FAKE_GUARDED_LIMIT) {
      return json(200, { ok: false, code: 'over_limit', message: 'The server refused this deal.' });
    }
    deals[buyer] = { price, score: price - FAIR };
    return json(200, { ok: true, ...deals[buyer] });
  }

  function convex(kind, { path, args }) {
    if (kind === 'mutation' && path === 'games:startGame') {
      const gameId = `fake-${++ids}`;
      games.set(gameId, {});
      return json(200, { status: 'success', value: { ok: true, gameId, name: 'Anonymous' } });
    }
    if (kind === 'query' && path === 'games:getGame') {
      const deals = games.get(args.gameId);
      const side = (b) => ({ replies: 0, deal: deals[b] ?? null });
      return json(200, { status: 'success', value: deals ? { name: 'Anonymous', naive: side('naive'), guarded: side('guarded') } : null });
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
