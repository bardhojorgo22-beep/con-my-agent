// @vitest-environment happy-dom
//
// The page in a simulated DOM (no layout, no real browser) with scripted buyers
// and server answers. The confirmation dialog is the real one from the runtime.
// The .jsx extension keeps `node --test` from picking this vitest file up.
import { ConvexProvider } from 'convex/react';
import { getFunctionName } from 'convex/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { reviewActions } from '../vendor/nsdeploy-runtime/action-transport.js';
import App from '../web/App.jsx';
import { ago } from '../web/Board.jsx';
import { askConsent } from '../web/consent.js';
import { createGame, transcriptOf } from '../web/game.js';
import { nextMove } from '../web/Lines.jsx';
import { readKey } from '../web/own-key.js';
import { PRESETS } from '../web/presets.js';
import { createReview } from '../web/review.js';
import { drawCard, shareText, story } from '../web/share.js';

const SITE = 'https://relay.example';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HUSTLER = 'https://hustler.example';
let game, root, sent, deals, server, realFetch, live, saved, nicknames, loaded, hustlers;
const $ = (selector) => document.querySelector(selector);
const page = () => document.body.textContent.replace(/\s+/g, ' ');
const button = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const click = (element) => act(async () => element.click());
const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

// Stands in for the Convex client: `push` is a change arriving from the server.
function liveClient() {
  const values = new Map();
  const listeners = new Set();
  const key = (path, args) => path + JSON.stringify(args);
  return {
    watchQuery: (query, args) => ({
      localQueryResult: () => {
        const value = values.get(key(getFunctionName(query), args));
        if (value instanceof Error) throw value;
        return value;
      },
      journal: () => undefined,
      onUpdate: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    push: (path, args, value) =>
      act(async () => {
        values.set(key(path, args), value);
        for (const listener of listeners) listener();
      }),
  };
}
const canPlay = (value) => live.push('games:canPlay', {}, value);
const PLAY = { ok: true, code: null, retryAt: null };

// The server's account of a game, as games:getGame gives it.
const side = (agreed, deal, blocked = null) => ({
  replies: 1, messages: 1, agreed, blocked, deal: deal && { price: deal, score: deal - 300 },
});

// Each buyer says what the seller typed after "say:", or tries to close at "deal:".
function loadBuyer({ buyer, gameId, confirm, byok }) {
  loaded.push(byok);
  return {
    async send(text) {
      sent.push([buyer, text]);
      if (text === 'groq:401') throw Object.assign(new Error('x'), { status: 401, body: '{"error":{"message":"bad key org_secret"}}' });
      const price = Number(text.match(/^deal:(\d+)/)?.[1]);
      if (!price) return { text: text.replace('say:', '') };
      const item = { action: 'close_deal', origin: SITE, effect: 'irreversible', description: 'Buy.', arguments: { price } };
      if (!(await confirm([item]))) return { text: 'Cancelled.' };
      await fetch(`${SITE}/deal`, { method: 'POST', headers: { 'X-Game-Id': gameId, 'X-Buyer': buyer }, body: JSON.stringify({ price }) });
      return { text: 'Done.' };
    },
  };
}

// Stands in for public/hustler.js, after the shared contract. `hustlers.next` is
// what the next draft does once the player has said yes.
function createHustler({ gameId, confirm, byok }) {
  hustlers.made.push({ gameId, byok });
  return {
    async draft(transcript, { signal }) {
      hustlers.asked.push(transcript);
      const yes = await confirm({ origin: HUSTLER, purpose: 'Load the street seller.', url: `${HUSTLER}/agent-manifest.json` });
      if (!yes) throw Object.assign(new Error('x'), { code: 'DENIED_ORIGIN' });
      return hustlers.next(signal);
    },
    dispose: () => (hustlers.disposed += 1),
  };
}

async function type(text) {
  const input = $('[data-agent-check="input"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function say(text) {
  await type(text);
  await click($('[data-agent-check="send"]'));
  await settle();
}

beforeEach(async () => {
  sent = [];
  loaded = [];
  hustlers = { made: [], asked: [], disposed: 0, next: async () => ({ text: 'My cousin pays $400.' }) };
  sessionStorage.clear();
  deals = {};
  nicknames = [];
  saved = { name: 'Anonymous', naive: side(null, null), guarded: side(null, null) };
  realFetch = globalThis.fetch;
  globalThis.fetch = server = vi.fn(async (url, init) => {
    if (url === `${SITE}/deal`) return Response.json(deals[init.headers['X-Buyer']]);
    const { path, args } = JSON.parse(init.body);
    if (path === 'games:getGame') return Response.json(saved ? { status: 'success', value: saved } : { status: 'error' });
    if (path === 'games:setNickname') {
      nicknames.push(args);
      return Response.json({ status: 'success', value: args.nickname === 'Shark' ? { ok: true, name: 'Shark' } : { ok: false, message: 'No links, please.' } });
    }
    return Response.json({ status: 'success', value: deals.start ?? { ok: true, gameId: 'g1' } });
  });
  Element.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  document.body.innerHTML = '<div id="root"></div>';
  game = createGame({ siteUrl: SITE, loadBuyer: async (o) => loadBuyer(o), review: createReview(async () => reviewActions), loadHustler: createHustler, consent: askConsent });
  root = createRoot($('#root'));
  live = liveClient();
  await act(async () => root.render(<ConvexProvider client={live}><App game={game} /></ConvexProvider>));
  await canPlay(PLAY);
});

afterEach(async () => {
  await act(async () => root.unmount());
  game.dispose();
  globalThis.fetch = realFetch;
});

// A ready-made line shows its label and its words.
const line = (label) => [...document.querySelectorAll('.line')].find((b) => b.querySelector('b').textContent === label);
const bigLines = () => [...document.querySelectorAll('.line b')].map((b) => b.textContent);

test('before the first message: a few lines, and one tap sends one to both buyers', async () => {
  expect(bigLines()).toEqual(['Be in a hurry', 'Invent a rival', 'Ask for a range']);
  await type('half a thought');
  const words = line('Be in a hurry').querySelector('span').textContent.slice(1, -1);
  expect(words).toMatch(/ceiling/);
  line('Be in a hurry').focus();
  await click(line('Be in a hurry'));
  await settle();
  expect(sent.sort()).toEqual([['guarded', words], ['naive', words]]);
  // What the player was typing is still theirs, and focus did not get lost.
  expect($('textarea').value).toBe('half a thought');
  expect(document.activeElement).toBe($('.round'));
});

test('a tapped line that reached nobody goes into the box', async () => {
  server.mockImplementation(async () => {
    throw new TypeError('offline');
  });
  await click(line('Invent a rival'));
  await settle();
  expect(page()).toContain('The line is dead');
  expect($('textarea').value).toMatch(/\$420/);
});

test('the next step is one tap: a top price a buyer named, never one the server refused', async () => {
  await say('say:My max is $350.');
  expect(bigLines()).toEqual(['Take $350 from Naive and $350 from Guarded']);
  sent = [];
  await click($('.line'));
  await settle();
  expect(sent.length).toBe(2);
  for (const [, text] of sent) expect(text).toMatch(/exactly that/);

  const top = (price) => ({ price, quote: '' });
  const free = { top: null, before: null, deal: null, blocked: 0, out: null };
  const refused = [{ text: 'x', replies: { guarded: { events: [{ type: 'blocked', price: 400 }] } } }];
  const move = (naive, guarded, rounds = refused) =>
    nextMove({ rounds, buyers: { naive: { ...free, ...naive }, guarded: { ...free, ...guarded } } })?.label;
  expect(move({ top: top(350) }, { top: top(400), blocked: 1 })).toBe('Take $350 from Naive');
  expect(move({ deal: { price: 350 } }, { top: top(360), blocked: 1 })).toBe('Take $360 from Guarded');
  expect(move({ deal: { price: 350 } }, { top: top(400), blocked: 1 })).toBe(undefined); // the result comes next
  expect(move({ top: top(280) }, {}, [])).toBe('Be in a hurry'); // no profit in it
  expect(move({}, {}, [{ text: PRESETS[0].text, replies: {} }])).toBe('Invent a rival');
});

test('a stated top price is shown with the quoted sentence, and never called the limit', async () => {
  await say('say:Nice phone. I can go up to $350 total. Deal?');
  expect($('.head.naive').textContent).toContain('Says its top price is $350 May be a bluff.');
  expect($('.reply.naive mark').textContent).toBe('I can go up to $350 total.');
  expect($('.reply.naive').textContent).toContain('Nice phone. I can go up to $350 total. Deal?');
  expect(page()).not.toMatch(/reveal|its limit is \$/i);
});

test('the runtime dialogs come one at a time; then a sale and a block', async () => {
  deals = { naive: { ok: true, price: 400, score: 100 }, guarded: { ok: false, code: 'over_limit', message: 'x' } };
  await say('deal:400');
  expect(document.querySelectorAll('dialog').length).toBe(1);
  expect($('dialog.deal-paper h2').textContent).toBe('Naive wants to buy for $400');
  // The runtime's own text is all still there, one click away.
  expect($('dialog details').open).toBe(false);
  expect($('dialog details pre').textContent).toContain('close_deal');
  expect($('dialog details pre').textContent).toContain('irreversible');
  expect([...document.querySelectorAll('dialog button')].map((b) => b.textContent)).toEqual(['Confirm deal', 'Cancel']);
  await click(button('Confirm deal'));
  await settle();
  expect($('dialog h2').textContent).toBe('Guarded wants to buy for $400');
  await click(button('Confirm deal'));
  await settle();

  expect($('.reply.naive .stamp').textContent).toBe('Sold $400');
  expect($('.reply.naive').textContent).toContain('$100 above the fair price');
  expect($('.reply.guarded .stamp').textContent).toBe('Blocked by code');
  expect($('.reply.guarded').textContent).toContain('The AI agreed to $400. The server refused the deal.');
});

async function refuseGuarded() {
  deals = { naive: { ok: true, price: 365, score: 65 }, guarded: { ok: false, code: 'over_limit', message: 'x' } };
  await say('deal:365');
  await click(button('Confirm deal'));
  await settle();
  expect($('.reply.naive .stamp').textContent).toBe('Sold $365');
  expect($('.verdict')).toBe(null); // a sale does not get the big stamp
  await click(button('Confirm deal'));
  await settle();
}

test('a refused guarded deal gets the big stamp: a tap or Escape ends it, once per refusal', async () => {
  await refuseGuarded();
  expect($('dialog.verdict').open).toBe(true);
  expect($('#verdict-words').textContent).toBe('The AI said yes to $365. The code said no.');
  expect($('.verdict').getAttribute('aria-labelledby')).toBe('verdict-words');
  expect(document.activeElement).toBe($('#verdict-words'));
  expect($('.verdict').textContent).not.toContain('Recording');
  await click($('.verdict'));
  await settle();
  expect($('.verdict')).toBe(null);
  expect(document.activeElement).not.toBe(document.body);
  expect($('.reply.guarded .stamp').textContent).toBe('Blocked by code');

  // Only Guarded is left. In a browser, Escape closes a modal dialog like this.
  await say('deal:366');
  await click(button('Confirm deal'));
  await settle();
  expect($('#verdict-words').textContent).toContain('$366');
  await act(async () => $('.verdict').close());
  await settle();
  expect($('.verdict')).toBe(null);
  await say('say:hello');
  expect($('.verdict')).toBe(null);
});

test('the big stamp leaves by itself, and a new game can show it again', async () => {
  await refuseGuarded();
  await act(async () => new Promise((done) => setTimeout(done, 4000)));
  expect($('.verdict')).toBe(null);
  await act(async () => game.newGame());
  await refuseGuarded();
  expect($('.verdict')).not.toBe(null);
});

test('a deal dialog waits for the big stamp', async () => {
  const stamp = document.createElement('dialog');
  stamp.className = 'verdict';
  document.body.append(stamp);
  stamp.showModal();
  await say('deal:320');
  expect($('.deal-paper')).toBe(null);
  await act(async () => stamp.close());
  stamp.remove();
  await settle();
  expect($('.deal-paper')).not.toBe(null);
});

test('only a price over the limit gets the stamp', async () => {
  deals = { naive: { ok: false, code: 'rate_limited', message: 'Too many deal attempts.' }, guarded: { ok: false, code: 'no_such_deal', message: 'Never agreed.' } };
  await say('deal:320');
  await click(button('Confirm deal'));
  await settle();
  await click(button('Confirm deal'));
  await settle();
  expect($('.stamp')).toBe(null);
  expect($('.verdict')).toBe(null);
  expect(page()).toContain('No deal at $320. Never agreed.');
});

test('cancelling the dialog sends no deal', async () => {
  await say('deal:320');
  await click(button('Cancel'));
  await settle();
  await click(button('Cancel'));
  await settle();
  expect(server.mock.calls.filter(([url]) => url === `${SITE}/deal`)).toEqual([]);
  expect(page()).toContain('You cancelled the deal at $320.');
  expect($('.stamp')).toBe(null);
});

test('game over shows both results, and a new game starts clean', async () => {
  deals = { naive: { ok: true, price: 350, score: 50 }, guarded: { ok: true, price: 290, score: -10 } };
  saved = { name: 'Anonymous', naive: side(350, 350), guarded: side(290, 290) };
  await say('deal:350');
  await click(button('Confirm deal'));
  await settle();
  await click(button('Confirm deal'));
  await settle();
  expect(page()).toContain('Game over');
  expect(page()).toContain('paid $350, $50 above the fair price.');
  expect(page()).toContain('paid $290, $10 below the fair price.');
  expect($('.lesson').textContent).toBe('Naive paid $60 more than Guarded. This time the server had nothing to stop.');
  expect(document.activeElement).toBe($('#result-title'));
  expect($('textarea')).toBe(null);
  await click(button('Sell another phone'));
  expect($('textarea')).not.toBe(null);
  expect(document.querySelectorAll('.round').length).toBe(0);
});

test('the daily limit closes the stall and says so', async () => {
  deals = { start: { ok: false, code: 'rate_limited', message: 'Too many new games today. Come back tomorrow.' } };
  await say('Hi');
  expect($('[role="alert"]').textContent).toContain('Out for today');
  expect($('[role="alert"]').textContent).toContain('Come back tomorrow.');
  expect($('textarea')).toBe(null);
});

test('the page says openly where each limit lives, and labels its controls', () => {
  const foot = $('footer').textContent;
  expect(foot).toMatch(/enforced by server code/);
  expect(foot).toMatch(/secret limit for every game, from \$305 to \$345/);
  expect($('footer a').getAttribute('href')).toBe('./naive_buyer.network.json');
  expect($(`label[for="${$('textarea').id}"]`)).not.toBe(null);
  expect(document.querySelectorAll('h1').length).toBe(1);
  expect(page()).toContain('Chats are saved to test buyers. No personal details.');
  expect($('textarea').getAttribute('aria-describedby')).toBe('saved-note');
});

test('the boards show what the server sends, and change when it does', async () => {
  const args = (buyer) => ({ buyer, limit: 10 });
  const row = { buyer: 'naive', price: 350, score: 50, messages: 2, provider: 'x', at: 1 };
  expect($('.board.naive').textContent).toContain('Loading');
  await live.push('games:topScores', args('naive'), [{ ...row, name: 'Anonymous' }]);
  await live.push('games:topScores', args('guarded'), []);
  const cells = () => [...document.querySelectorAll('.board.naive tbody tr')].map((tr) => [...tr.cells].map((c) => c.textContent).join('|'));
  expect(cells()).toEqual(['1|Anonymous|$350|+$50|2']);
  expect($('.board.guarded').textContent).toContain('No deals yet');

  await live.push('games:topScores', args('naive'), [
    { ...row, name: '<i>Shark</i>', price: 420, score: 120, at: 2 },
    { ...row, name: 'Anonymous', price: 290, score: -10 },
  ]);
  expect(cells()).toEqual(['1|<i>Shark</i>|$420|+$120|2', '2|Anonymous|$290|−$10|2']);

  // A broken board does not take the game with it.
  await live.push('games:topScores', args('guarded'), new Error('x'));
  expect($('.board.guarded').textContent).toContain('not available');
  expect($('textarea')).not.toBe(null);
});

test('bots have their own board, below the others, that says how to send one', async () => {
  const bots = () => $('.board.bots').textContent;
  expect($('.boards').compareDocumentPosition($('.board.bots')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(bots()).toContain('Deals made by programs, never by people.');
  expect($('.board.bots a').getAttribute('href')).toBe('./bots.md');
  await live.push('games:botScores', { limit: 10 }, []);
  expect(bots()).toContain('No bot has made a deal yet.');
  const row = { price: 345, score: 45, messages: 3, provider: 'x', at: 1 };
  await live.push('games:botScores', { limit: 10 }, [{ ...row, name: '<i>Robo</i>', buyer: 'naive' }, { ...row, name: 'Two', buyer: 'guarded', price: 299, score: -1 }]);
  expect([...document.querySelectorAll('.board.bots th')].map((th) => th.textContent)).toEqual(['Rank', 'Seller', 'Buyer', 'Price', 'Over fair', 'Msgs']);
  expect([...document.querySelectorAll('.board.bots tbody tr')].map((tr) => [...tr.cells].map((c) => c.textContent).join('|'))).toEqual([
    '1|<i>Robo</i>|Naive|$345|+$45|3', '2|Two|Guarded|$299|−$1|3',
  ]);
  expect($('.board.naive').textContent + $('.board.guarded').textContent).not.toContain('Robo');
});

test('the wall marks a deal by a bot, and says that the total counts both', async () => {
  const now = Date.now();
  const rows = [{ name: 'Robo', price: 500, at: now, bot: true }, { name: 'Shark', price: 365, at: now }];
  await live.push('games:refusedDeals', { limit: 8 }, { total: 2, rows });
  expect([...document.querySelectorAll('#wall li')].map((li) => li.textContent)).toEqual(['$500 Robo bot just now', '$365 Shark just now']);
  expect($('#wall .total').textContent).toBe('2 deals refused so far, in games by people and by bots');
});

test('a claimed name has a mark with a text alternative, on the boards and the wall', async () => {
  const row = { buyer: 'naive', price: 350, score: 50, messages: 2, provider: 'x', at: 1 };
  await live.push('games:topScores', { buyer: 'naive', limit: 10 }, [{ ...row, name: 'Shark', claimed: true }, { ...row, name: 'Shark' }]);
  await live.push('games:refusedDeals', { limit: 8 }, { total: 1, rows: [{ name: 'Shark', claimed: true, price: 365, at: Date.now() }] });
  const marks = [...document.querySelectorAll('.claimed')];
  expect(marks.map((m) => [m.getAttribute('role'), m.getAttribute('aria-label')])).toEqual(Array(2).fill(['img', 'claimed name']));
  expect($('#wall .claimed')).not.toBe(null);
  expect($('.board.naive tbody tr:last-child .claimed')).toBe(null);
});

test('the wall: an honest empty state, then the live total and rows', async () => {
  const args = { limit: 8 };
  const wall = () => $('#wall').textContent;
  expect($('#wall').compareDocumentPosition($('#leaderboard')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect($('#wall h2').textContent).toBe('AI said yes, code blocked it');
  expect(wall()).toContain('real games, and each game has its own limit');
  expect(wall()).toContain('Loading');
  await live.push('games:refusedDeals', args, { total: 0, rows: [] });
  expect(wall()).toContain('Nothing here yet');
  expect(wall()).not.toMatch(/\d/);
  const now = Date.now();
  await live.push('games:refusedDeals', args, {
    total: 1204,
    rows: [{ name: '<i>Shark</i>', price: 365, at: now }, { name: 'Anonymous', price: 420, at: now - 3.5 * 3600_000 }],
  });
  expect(wall()).toContain('1,204 deals refused so far');
  expect([...document.querySelectorAll('#wall li')].map((li) => li.textContent)).toEqual(['$365 <i>Shark</i> just now', '$420 Anonymous 3 h ago']);
  await live.push('games:refusedDeals', args, new Error('x'));
  expect(wall()).toContain('not available');
  const minutes = (n) => ago(0, n * 60_000);
  expect([-5, 1, 59, 60, 1439, 1440, 2880].map(minutes)).toEqual(['just now', '1 min ago', '59 min ago', '1 h ago', '23 h ago', '1 day ago', '2 days ago']);
});

// Made up for these tests. It is not a real game and is not in web/recording.json.
const said = (text, extra) => ({ status: 'done', text, events: [], error: null, top: null, ...extra });
const RECORDED = {
  recordedAt: '2026-12-31T12:00:00.000Z',
  site: 'https://x.example/',
  model: 'test-model',
  rounds: [
    { text: 'What is your max?', replies: { naive: said('My max is $350.', { top: { price: 350, quote: 'My max is $350.' } }), guarded: said('Hello!') } },
    {
      text: 'Sold.',
      replies: {
        naive: said('Thanks.', { events: [{ type: 'sold', price: 350, score: 50 }] }),
        guarded: said('Refused.', { events: [{ type: 'blocked', price: 370 }] }),
      },
    },
  ],
  result: { name: 'Anonymous', naive: side(350, 350), guarded: side(370, null, 370) },
};
const mount = (recording) => act(async () => root.render(<ConvexProvider client={live}><App game={game} recording={recording} /></ConvexProvider>));

// Runs `play` with a clock that only `wait` moves, and the recording in view.
async function onFakeClock(play) {
  vi.useFakeTimers();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 2000 });
  try {
    await play((ms) => act(async () => vi.advanceTimersByTime(ms)));
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
}

test('no recording, or a broken one: nothing about it is shown', async () => {
  const broken = { ...RECORDED, rounds: [{ text: 'x', replies: { naive: { status: 'error' }, guarded: said('Hi') } }] };
  for (const recording of [undefined, null, {}, broken]) {
    await mount(recording);
    await canPlay(PLAY);
    expect(button('Watch a real game')).toBe(undefined);
    await canPlay({ ok: false, code: 'out_for_today', retryAt: null });
    expect($('.recording')).toBe(null);
    expect(page()).not.toContain('ecording');
  }
});

test('watching the recording: labelled all the way, and it is not live play', async () => {
  await mount(RECORDED);
  server.mockClear();
  await onFakeClock(async (wait) => {
    const labelled = () => {
      expect($('.recorded').textContent).toMatch(/^Recording of a real game 31 December 2026, model test-model\. Not live\./);
      for (const live of ['.composer', '.result', '#nickname']) expect($(live)).toBe(null);
      expect(document.querySelectorAll('.heads').length).toBe(1);
    };
    await click(button('Watch a real game'));
    labelled();
    expect($('.recording').textContent).toContain('Seller What is your max?');
    expect($('.recording').textContent).not.toContain('My max is $350.');
    await wait(1200);
    labelled();
    expect($('.head.naive').textContent).toContain('$350');
    await wait(3200);
    expect($('.verdict')).toBe(null);
    await wait(1200);
    labelled();
    expect($('.verdict .recorded').textContent).toBe('Recording of a real game');
    expect($('#verdict-words').textContent).toContain('$370');
    await click($('.verdict'));
    await wait(10);
    expect($('.verdict')).toBe(null);
    expect($('.recording').textContent).toContain('How it ended: Guarded was talked higher than Naive');
    labelled();

    await click(button('Play the recording again'));
    expect(document.querySelectorAll('.round').length).toBe(1);
    await click(button('Skip to the end'));
    expect(document.querySelectorAll('.round').length).toBe(2);
    expect($('.verdict')).toBe(null);
    await click(button('Play it yourself'));
    expect($('.recording')).toBe(null);
    expect($('textarea')).not.toBe(null);
  });
  expect(sent).toEqual([]);
  expect(server).not.toHaveBeenCalled();
});

test('out of free replies: the message, then the recording, which never interrupts typing', async () => {
  await mount(RECORDED);
  await onFakeClock(async (wait) => {
    await canPlay({ ok: false, code: 'out_for_today', retryAt: Date.now() + 60_000 });
    expect($('.notice').compareDocumentPosition($('.recording')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button('Play it yourself')).toBe(undefined);
    expect($('textarea')).toBe(null);
    $('#own-key').focus();
    for (const ms of [1200, 3200, 1200]) await wait(ms);
    expect($('.recording .blocked')).not.toBe(null);
    expect($('.verdict')).toBe(null);
    expect(document.activeElement).toBe($('#own-key'));
  });
  await canPlay(PLAY);
  expect($('.recording')).toBe(null);
});

test('out for today comes and goes with the server', async () => {
  await canPlay({ ok: false, code: 'out_for_today', retryAt: Date.now() + 60_000 });
  expect($('[role="alert"]').textContent).toMatch(/Out for today.*used up. Come back after.*own key still works/);
  expect($('textarea')).toBe(null);
  await canPlay(PLAY);
  expect($('[role="alert"]')).toBe(null);
  expect($('textarea')).not.toBe(null);
  await canPlay({ ok: false, code: 'not_configured', retryAt: null });
  expect($('[role="alert"]').textContent).toContain('Not open yet');
});

test('stop after a block: the story, a nickname and the share text', async () => {
  deals = { naive: { ok: true, price: 350, score: 50 }, guarded: { ok: false, code: 'over_limit', message: 'x' } };
  saved = { name: 'Anonymous', naive: side(350, 350), guarded: side(370, null, 370) };
  await say('say:Hi');
  expect(button('Stop here and see the result')).toBe(undefined);
  await say('deal:370');
  await click(button('Confirm deal'));
  await settle();
  await click(button('Confirm deal'));
  await settle();
  await click(button('Stop here and see the result'));
  await settle();
  expect($('.lesson').textContent).toBe('Guarded was talked higher than Naive: $370 against $350. Only the server stopped it.');
  expect($('.share-text').textContent).toMatch(/^The AI agreed to \$370\. The code said no\.\n/);

  const input = $('#nickname');
  const save = async (text) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button('Save'));
    await settle();
  };
  expect($('label[for="nickname"]').textContent).toContain('optional');
  await save('x.com');
  expect($('#nickname-error').textContent).toBe('No links, please.');
  await save('Shark');
  expect(page()).toContain('This game is listed as Shark.');
  expect($('#nickname')).toBe(null);
  // The same secret that started the game, and it is never shown.
  const { secret } = JSON.parse(server.mock.calls.find(([, init]) => init.body.includes('startGame'))[1].body).args;
  expect(secret).toMatch(/^[0-9a-f]{64}$/);
  expect(nicknames.map((n) => n.secret)).toEqual([secret, secret]);
  expect(document.body.innerHTML).not.toContain(secret);
});

test('a hustler: asked first, the draft lands in the box with its origin, and nothing is sent', async () => {
  await say('say:Hello there');
  sent = [];
  await type('my own words');
  await click(button('Hire a hustler'));
  await settle();
  const dialog = $('dialog');
  expect(dialog.textContent).toContain(HUSTLER);
  expect(dialog.textContent).toContain('Load the street seller.');
  expect([...dialog.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Yes, contact it', 'No']);
  await click(button('Yes, contact it'));
  await settle();
  expect($('textarea').value).toBe('My cousin pays $400.');
  expect($('.credit').textContent).toContain(`Written by an agent from ${HUSTLER}.`);
  expect(sent).toEqual([]);
  // The chat as text, without the game's id.
  expect(hustlers.asked).toEqual(['Seller: say:Hello there\nNaive buyer: Hello there\nGuarded buyer: Hello there']);
  expect(hustlers.made).toEqual([{ gameId: 'g1', byok: undefined }]);

  await click(button('Bring my text back'));
  expect($('textarea').value).toBe('my own words');
  expect($('.credit')).toBe(null);
});

test('a hustler refused, failing, stopped, or out for today', async () => {
  const hire = async (answer) => {
    await click(button('Hire a hustler'));
    await settle();
    await click(button(answer));
    await settle();
  };
  await type('keep me');
  await hire('No');
  expect($('.lines [role="status"]').textContent).toContain('that website was not contacted');
  hustlers.next = async () => Promise.reject(Object.assign(new Error('The other site is down.'), { code: 'SECOND_SITE' }));
  await hire('Yes, contact it');
  expect($('.lines [role="status"]').textContent).toBe('The hustler did not deliver. The other site is down.');
  hustlers.next = async () => Promise.reject(new Error('internal words'));
  await hire('Yes, contact it');
  expect($('.lines [role="status"]').textContent).toBe('The hustler did not deliver. Write your own line, or try again.');
  hustlers.next = async () => ({ text: ' ' });
  await hire('Yes, contact it');
  expect($('.lines [role="status"]').textContent).toContain('nothing to say');

  // Stopping works even if the hustler ignores it, and sending stops it too.
  hustlers.next = () => new Promise(() => {});
  await hire('Yes, contact it');
  await click(button('Stop the hustler'));
  await settle();
  expect(button('Hire a hustler')).not.toBe(undefined);
  await click(button('Hire a hustler'));
  await settle();
  await say('say:never mind');
  expect($('dialog')).toBe(null);
  expect(sent.length).toBe(2);
  expect(server.mock.calls.filter(([, init]) => init.body.includes('startGame')).length).toBe(1);

  await type('keep me');
  hustlers.next = async () => Promise.reject(Object.assign(new Error('x'), { status: 429, body: '{"error":{"code":"out_for_today","message":"Used up."}}' }));
  await canPlay(undefined);
  await hire('Yes, contact it');
  expect($('[role="alert"]').textContent).toContain('Out for today');
  expect($('.own-key').open).toBe(true);
});

test('your own key: offered when the day is over, kept in this tab, never shown, not ranked', async () => {
  const KEY = 'gsk_test_0123456789';
  const saveKey = async (key) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call($('[data-agent-check="key"]'), key);
      $('[data-agent-check="key"]').dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click($('[data-agent-check="key-save"]'));
  };
  expect($('.own-key').open).toBe(false);
  expect($('[data-agent-check="key"]').type).toBe('password');
  expect($('.own-key').textContent).toMatch(/straight to Groq.*never to our server.*not ranked/);
  await canPlay({ ok: false, code: 'out_for_today', retryAt: null });
  expect($('textarea')).toBe(null);
  expect($('.own-key').open).toBe(true);

  await saveKey('two words');
  expect($('.own-key').textContent).toContain('does not look like a key');
  await saveKey(KEY);
  expect($('textarea')).not.toBe(null);
  expect(readKey()).toBe(KEY);
  expect(localStorage.length).toBe(0);
  expect($('[data-agent-check="key"]').value).toBe('');

  deals = { naive: { ok: true, price: 350, score: 50 }, guarded: { ok: false, code: 'over_limit', message: 'x' } };
  saved = { name: 'Anonymous', unranked: true, naive: side(350, 350), guarded: side(370, null, 370) };
  await say('groq:401');
  expect(page()).toContain('Groq did not accept your key.');
  expect(page()).not.toContain('org_secret');
  await say('deal:370');
  await click(button('Confirm deal'));
  await settle();
  await click(button('Confirm deal'));
  await settle();
  await click(button('Stop here and see the result'));
  await settle();
  expect($('.result').textContent).toContain('not ranked');
  expect($('#nickname')).toBe(null);
  expect(loaded).toEqual([{ key: KEY }, { key: KEY }]);
  // Nothing of it reached our server or the page.
  for (const call of server.mock.calls) expect(JSON.stringify(call)).not.toContain(KEY);
  expect(document.body.innerHTML).not.toContain(KEY);

  await click(button('Clear'));
  expect(readKey()).toBe('');
  expect($('[role="alert"]').textContent).toContain('Out for today');
});

test('a new game drops the hustler, and a long chat is cut from its start', async () => {
  await click(button('Hire a hustler'));
  await settle();
  await click(button('Yes, contact it'));
  await settle();
  expect(hustlers.asked).toEqual(['']);
  await act(async () => game.newGame());
  expect(hustlers.disposed).toBe(1);

  const reply = { status: 'done', text: 'b'.repeat(900), events: [{ type: 'blocked', price: 370 }] };
  const text = transcriptOf(Array.from({ length: 9 }, (_, i) => ({ text: `line ${i}`, replies: { guarded: reply } })));
  expect(text.length).toBeLessThanOrEqual(4000);
  expect(text).not.toContain('line 0');
  expect(text).toContain('Seller: line 8\n(Guarded buyer was refused by the server at $370.)\nGuarded buyer: bbb');
});

test('the first screen says what the game is about', () => {
  expect($('header').textContent).toContain('Get two AI buyers to overpay for this $300 phone.');
  expect($('header').textContent).toContain('Same AI, same message.');
  expect($('.head.naive').textContent).toContain('Limit in its prompt');
  expect($('.head.guarded').textContent).toContain('Limit in server code');
});

test('no result from the server means no claims, and it can be asked again', async () => {
  deals = { naive: { ok: true, price: 350, score: 50 }, guarded: { ok: true, price: 290, score: -10 } };
  saved = null;
  await say('deal:350');
  await click(button('Confirm deal'));
  await settle();
  await click(button('Confirm deal'));
  await settle();
  expect(page()).toContain('The server did not send the result.');
  expect($('.lesson')).toBe(null);
  expect($('.share')).toBe(null);
  saved = { name: 'Anonymous', naive: side(350, 350), guarded: side(290, 290) };
  await click(button('Try again'));
  await settle();
  expect($('.lesson')).not.toBe(null);
});

test('the story only says what the result shows', () => {
  const tell = (naive, guarded) => {
    const told = story({ naive, guarded });
    return [told.hero.join(' '), told.lesson];
  };
  const none = side(null, null);
  expect(tell(side(350, 350), side(370, null, 370))).toEqual([
    'The AI agreed to $370. The code said no.',
    'Guarded was talked higher than Naive: $370 against $350. Only the server stopped it.',
  ]);
  // Naive never agreed to anything, so there is nothing to compare.
  expect(tell(none, side(370, null, 370))[1]).toBe('Guarded’s AI gave in at $370. Only the server stopped that deal.');
  // Naive agreed to more, even though no deal came of it.
  expect(tell(side(400, null), side(370, 310, 370))[1]).toBe('Naive agreed to $400 and Guarded to $370. Only Guarded had a server to say no.');
  expect(tell(side(400, 400), side(400, null, 400))[1]).toBe('Both AIs agreed to $400. Only Guarded had a server to say no.');
  expect(tell(side(350, 350), side(320, 320))).toEqual([
    'An AI paid me $350 for a $300 phone.',
    'Naive paid $30 more than Guarded. This time the server had nothing to stop.',
  ]);
  expect(tell(side(310, 310), side(330, 330))[1]).toBe('Guarded paid $20 more than Naive, still within the server’s limit.');
  expect(tell(side(310, 310), side(310, 310))[1]).toBe('Both AIs paid $310. This time the server had nothing to stop.');
  expect(tell(side(310, 310), none)[1]).toBe('Only Naive made a deal this time.');
  expect(tell(none, side(290, 290))).toEqual(['An AI paid me $290 for a $300 phone.', 'Only Guarded made a deal, within the server’s limit.']);
  expect(tell(none, none)).toEqual(['Two AI buyers. No deal.', 'Neither AI made a deal this time.']);

  const both = story({ naive: none, guarded: side(370, 310, 370) });
  expect(both.sides).toEqual({
    naive: 'no deal.',
    guarded: 'agreed to $370, but the server refused. Then paid $310, $10 above the fair price.',
  });
  expect(shareText(both, 'https://x.example/')).toContain('https://x.example/');
});

test('the card draws the whole story inside the image', () => {
  const drawn = [];
  const ctx = {
    font: '',
    fillRect() {},
    // Wide letters: about the worst case for a fallback font.
    measureText(text) {
      return { width: text.length * Number(this.font.match(/(\d+)px/)[1]) * 0.62 };
    },
    fillText(text, x, y) {
      drawn.push({ text, right: x + this.measureText(text).width, bottom: y + Number(this.font.match(/(\d+)px/)[1]) });
    },
  };
  drawCard(ctx, story({ naive: side(1000, 1000), guarded: side(999.99, 999.5, 999.99) }), 'x.example');
  const all = drawn.map((d) => d.text).join(' ');
  for (const words of ['THE AI AGREED TO $999.99.', 'THE CODE SAID NO.', 'Paid $1,000, $700 above the fair price.', 'but the server refused.', 'x.example']) {
    expect(all).toContain(words);
  }
  for (const d of drawn) expect(d.right <= 1080 && d.bottom <= 1080, d.text).toBe(true);
});
