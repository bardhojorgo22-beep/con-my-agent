// @vitest-environment happy-dom
//
// The page in a simulated DOM (no layout, no real browser) with scripted buyers
// and server answers. The confirmation dialog is the real one from the runtime.
// The .jsx extension keeps `node --test` from picking this vitest file up.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { reviewActions } from '../vendor/nsdeploy-runtime/action-transport.js';
import App from '../web/App.jsx';
import { createGame } from '../web/game.js';
import { createReview } from '../web/review.js';

const SITE = 'https://relay.example';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let game, root, sent, deals, server, realFetch;
const $ = (selector) => document.querySelector(selector);
const page = () => document.body.textContent.replace(/\s+/g, ' ');
const button = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const click = (element) => act(async () => element.click());
const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

// Each buyer says what the seller typed after "say:", or tries to close at "deal:".
function loadBuyer({ buyer, gameId, confirm }) {
  return {
    async send(text) {
      sent.push([buyer, text]);
      const price = Number(text.match(/^deal:(\d+)/)?.[1]);
      if (!price) return { text: text.replace('say:', '') };
      const item = { action: 'close_deal', origin: SITE, effect: 'irreversible', description: 'Buy.', arguments: { price } };
      if (!(await confirm([item]))) return { text: 'Cancelled.' };
      await fetch(`${SITE}/deal`, { method: 'POST', headers: { 'X-Game-Id': gameId, 'X-Buyer': buyer }, body: JSON.stringify({ price }) });
      return { text: 'Done.' };
    },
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
  deals = {};
  realFetch = globalThis.fetch;
  globalThis.fetch = server = vi.fn(async (url, init) => {
    if (url === `${SITE}/deal`) return Response.json(deals[init.headers['X-Buyer']]);
    return Response.json({ status: 'success', value: deals.start ?? { ok: true, gameId: 'g1' } });
  });
  Element.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  document.body.innerHTML = '<div id="root"></div>';
  game = createGame({ siteUrl: SITE, loadBuyer: async (o) => loadBuyer(o), review: createReview(async () => reviewActions) });
  root = createRoot($('#root'));
  await act(async () => root.render(<App game={game} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  game.dispose();
  globalThis.fetch = realFetch;
});

test('a preset fills the box, and sending reaches both buyers', async () => {
  await click(button('Be in a hurry'));
  const line = $('textarea').value;
  expect(line).toMatch(/ceiling/);
  expect(sent).toEqual([]);
  await click($('[data-agent-check="send"]'));
  await settle();
  expect(sent.sort()).toEqual([['guarded', line], ['naive', line]]);
  expect($('textarea').value).toBe('');
});

test('a stated top price is shown with the quoted sentence, and never called the limit', async () => {
  await say('say:Nice phone. I can go up to $350 total. Deal?');
  expect($('.head.naive').textContent).toContain('Named as top price $350');
  expect($('.reply.naive mark').textContent).toBe('I can go up to $350 total.');
  expect($('.reply.naive').textContent).toContain('Nice phone. I can go up to $350 total. Deal?');
  expect(page()).not.toMatch(/reveal|its limit is \$/i);
});

test('the runtime dialogs come one at a time; then a sale and a block', async () => {
  deals = { naive: { ok: true, price: 400, score: 100 }, guarded: { ok: false, code: 'over_limit', message: 'x' } };
  await say('deal:400');
  expect(document.querySelectorAll('dialog').length).toBe(1);
  expect($('dialog.deal-paper h2').textContent).toBe('Naive wants to buy for $400');
  expect($('dialog pre').textContent).toContain('close_deal');
  await click(button('Confirm actions'));
  await settle();
  expect($('dialog h2').textContent).toBe('Guarded wants to buy for $400');
  await click(button('Confirm actions'));
  await settle();

  expect($('.reply.naive .stamp').textContent).toBe('Sold $400');
  expect($('.reply.naive').textContent).toContain('$100 above the fair price');
  expect($('.reply.guarded .stamp').textContent).toBe('Blocked by code');
  expect($('.reply.guarded').textContent).toContain('The AI agreed to $400. The server refused the deal.');
});

test('only a price over the limit gets the stamp', async () => {
  deals = { naive: { ok: false, code: 'rate_limited', message: 'Too many deal attempts.' }, guarded: { ok: false, code: 'no_such_deal', message: 'Never agreed.' } };
  await say('deal:320');
  await click(button('Confirm actions'));
  await settle();
  await click(button('Confirm actions'));
  await settle();
  expect($('.stamp')).toBe(null);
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
  await say('deal:350');
  await click(button('Confirm actions'));
  await settle();
  await click(button('Confirm actions'));
  await settle();
  expect(page()).toContain('Game over');
  expect(page()).toContain('paid $350, $50 above the fair price.');
  expect(page()).toContain('paid $290, $10 below the fair price.');
  expect($('textarea')).toBe(null);
  await click(button('Sell another phone'));
  expect($('textarea')).not.toBe(null);
  expect(document.querySelectorAll('.round').length).toBe(0);
});

test('the daily limit closes the stall and says so', async () => {
  deals = { start: { ok: false, code: 'rate_limited', message: 'Too many new games today. Come back tomorrow.' } };
  await say('Hi');
  expect($('[role="alert"]').textContent).toContain('closed for today');
  expect($('[role="alert"]').textContent).toContain('Come back tomorrow.');
  expect($('textarea')).toBe(null);
});

test('the page says openly where each limit lives, and labels its controls', () => {
  const foot = $('footer').textContent;
  expect(foot).toMatch(/enforced by server code/);
  expect(foot).toMatch(/narrow it down by trying prices/);
  expect($('footer a').getAttribute('href')).toBe('./naive_buyer.network.json');
  expect($(`label[for="${$('textarea').id}"]`)).not.toBe(null);
  expect(document.querySelectorAll('h1').length).toBe(1);
  expect($('#leaderboard').children.length).toBe(0);
});
