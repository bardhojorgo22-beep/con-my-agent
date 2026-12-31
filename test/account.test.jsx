// @vitest-environment happy-dom
//
// The page's optional sign-in, with the real @workos-inc/authkit-js package. WorkOS and
// the Convex functions are FAKES behind fetch, and leaving the page is imitated.
// The .jsx extension keeps `node --test` from picking this vitest file up.
import { pathToFileURL } from 'node:url';
import { ConvexProvider } from 'convex/react';
import { getFunctionName } from 'convex/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createAccount } from '../web/account.js';
import App from '../web/App.jsx';
import { createGame } from '../web/game.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const HOME = 'https://game.example/';
const API = 'https://api.example';
const CLIENT = 'client_01TEST';
const AUTH = 'https://api.workos.com/user_management/authenticate';
const EMAIL = 'real.person@example.com';
const encode = (value) => btoa(JSON.stringify(value)).replace(/=+$/, '');
const TOKEN = `${encode({ alg: 'RS256' })}.${encode({ sub: 'user_1', sid: 'session_1', iat: 1000, exp: 1300 })}.sig`;

let pages = 0;
let root, game, account, loads, calls, claimed, workos, answers, left, realFetch;
const $ = (selector) => document.querySelector(selector);
const button = (text, inside = '.result') => [...$(inside).querySelectorAll('button')].find((b) => b.textContent === text);
const settle = () => act(async () => new Promise((done) => setTimeout(done, 30)));
const click = async (element) => {
  await act(async () => element.click());
  await settle();
};
const type = (selector, text) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call($(selector), text);
    $(selector).dispatchEvent(new Event('input', { bubbles: true }));
  });
const toWorkos = () => calls.filter((c) => c.url.includes('workos'));
const status = (place = '.result') => $(`${place} .claim [role="status"]`).textContent;
const CLAIM_GAME = 'Claim this name (optional, sign in with WorkOS)';
const CLAIM_BOARD = 'Claim a name (optional, sign in with WorkOS)';

const side = (price) => ({ replies: 1, messages: 1, agreed: price, blocked: null, deal: price && { price, score: price - 300 } });

async function fakeFetch(input, init = {}) {
  const url = String(input);
  const token = init.headers?.Authorization;
  calls.push({ url, token, body: init.body, credentials: init.credentials });
  if (url === AUTH) return workos();
  if (url.startsWith('https://api.workos.com/user_management/sessions/logout')) return new Response(null, { status: 204 });
  const { path, args } = JSON.parse(init.body);
  if (answers[path]) return answers[path](args, token);
  const value = {
    'games:startGame': () => ({ ok: true, gameId: 'g1' }),
    'games:getGame': () => ({ name: 'Anonymous', naive: side(350), guarded: side(null) }),
    'games:setNickname': () => ({ ok: true, name: args.nickname, ...(token && { claimed: true }) }),
    'claims:mine': () => ({ signedIn: token === `Bearer ${TOKEN}`, name: claimed }),
    'claims:claim': () => ({ ok: true, name: (claimed = args.name) }),
    'claims:release': () => ((claimed = null), { ok: true }),
  }[path]();
  return Response.json({ status: 'success', value });
}
const success = (value) => () => Response.json({ status: 'success', value });

// One page load. `clientId` is what the server says; null means sign-in is off.
async function load({ clientId = CLIENT, search = '' } = {}) {
  if (root) await act(async () => root.unmount());
  game?.dispose();
  const copy = `${pathToFileURL('node_modules/@workos-inc/authkit-js/dist/index.mjs').href}?page=${++pages}`;
  window.happyDOM.setURL(HOME + search);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot($('#root'));
  loads = 0;
  game = createGame({ siteUrl: 'https://relay.example', apiUrl: API, loadBuyer: async () => ({ send: async () => ({ text: 'Hi.' }) }), review: async () => true });
  account = createAccount({
    apiUrl: API,
    game,
    loadAuthKit: () => {
      loads += 1;
      return import(/* @vite-ignore */ copy); // a new page has none of the last one's tokens
    },
  });
  const values = { 'claims:signIn': { clientId }, 'games:canPlay': { ok: true, code: null, retryAt: null } };
  const live = {
    watchQuery: (query) => ({ localQueryResult: () => values[getFunctionName(query)], journal: () => undefined, onUpdate: () => () => {} }),
  };
  await act(async () => {
    void account.comeBack();
    root.render(<ConvexProvider client={live}><App game={game} account={account} /></ConvexProvider>);
  });
  await settle();
}

async function finishGame() {
  await act(async () => void (await game.send('Hello')));
  await act(async () => void (await game.finish()));
  await settle();
}
// Plays, types a name, and leaves for the sign-in page.
async function leave(typed = 'Shark') {
  await load();
  await finishGame();
  if (typed) await type('#nickname', typed);
  await click(button(CLAIM_GAME));
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  calls = [];
  claimed = null;
  answers = {};
  left = [];
  workos = () =>
    Response.json({ user: { id: 'user_1', email: EMAIL, first_name: 'Real' }, access_token: TOKEN, refresh_token: 'refresh_1', authentication_method: 'Password' });
  realFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(fakeFetch);
  vi.spyOn(window.location, 'assign').mockImplementation((url) => left.push(String(url)));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Element.prototype.scrollIntoView = () => {};
});
afterEach(async () => {
  await act(async () => root.unmount());
  root = null;
  game.dispose();
  game = null;
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

test('off: no button and nothing about WorkOS, at the board or after a game', async () => {
  await load({ clientId: null });
  await finishGame();
  expect($('#nickname')).not.toBe(null);
  expect($('.claim')).toBe(null);
  expect(document.body.textContent).not.toMatch(/WorkOS|sign in/i);
  expect([loads, toWorkos().length]).toEqual([0, 0]);
});

test('on: nothing is loaded or contacted before the button, and nicknames need no sign-in', async () => {
  await load();
  expect(button(CLAIM_BOARD, '#leaderboard')).not.toBe(undefined);
  await finishGame();
  const words = $('.result .claim').textContent;
  expect(words).toMatch(/hash.*do not store an email address, a real name or a sign-in token/);
  expect(words).toMatch(/A claim starts from now/);
  await type('#nickname', 'Minnow');
  await click(button('Save'));
  expect($('.result').textContent).toContain('listed as Minnow');
  expect(calls.every((c) => !c.token)).toBe(true);
  expect([loads, toWorkos().length, left.length]).toEqual([0, 0, 0]);
});

test('the button leaves with PKCE and the site root, and keeps only what naming the game needs', async () => {
  await leave();
  expect(loads).toBe(1);
  expect(toWorkos()).toEqual([]); // a navigation, no request
  const url = new URL(left[0]);
  expect(url.origin + url.pathname).toBe('https://api.workos.com/user_management/authorize');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: CLIENT, code_challenge: expect.any(String), code_challenge_method: 'S256', provider: 'authkit', redirect_uri: HOME, response_type: 'code',
  });
  const kept = JSON.parse(sessionStorage.getItem('con-my-agent-sign-in'));
  expect(kept).toEqual({ clientId: CLIENT, place: 'game', name: 'Shark', game: { gameId: 'g1', secret: expect.stringMatching(/^[0-9a-f]{64}$/) } });
  expect(left[0]).not.toContain(kept.game.secret);
});

test('back from the sign-in page: the result again, the name claimed and on the game, nothing left behind', async () => {
  await leave();
  const { secret } = JSON.parse(sessionStorage.getItem('con-my-agent-sign-in')).game;
  calls = [];
  await load({ search: '?code=abc' });
  expect($('#result-title')).not.toBe(null);
  expect($('.lesson').textContent).toBe('Only Naive made a deal this time.');
  expect($('.result').textContent).toContain('listed as Shark');
  expect(status()).toBe('The name Shark is yours from now on.');
  const sent = calls.filter((c) => c.token).map((c) => JSON.parse(c.body));
  expect(sent.map((c) => c.path)).toEqual(['claims:mine', 'claims:claim', 'games:setNickname']);
  expect(sent[2].args).toEqual({ gameId: 'g1', secret, nickname: 'Shark' });
  expect(location.href).toBe(HOME);
  expect([sessionStorage.length, localStorage.length]).toEqual([0, 0]);
  // WorkOS's answer has an email address. It goes nowhere.
  expect(toWorkos().map((c) => c.url)).toEqual([AUTH]);
  expect(JSON.stringify(calls)).not.toContain(EMAIL);
  expect(document.body.innerHTML).not.toMatch(/real\.person|eyJ/);
  await click(button('Sell another phone'));
  expect($('textarea')).not.toBe(null);
});

test('coming back without signing in, or with a sign-in that fails: the game and nickname still work', async () => {
  const failures = [
    ['', () => {}, 'You did not finish signing in.'],
    ['?error=access_denied&error_description=x', () => {}, 'You did not finish signing in.'],
    ['?code=abc', () => (workos = () => Response.json({ error_description: 'bad' }, { status: 400 })), 'Sign-in did not work.'],
    ['?code=abc', () => (workos = () => Promise.reject(new TypeError('offline'))), 'Sign-in did not work.'],
    // Convex does not accept the token, for example because auth.config was not deployed.
    ['?code=abc', () => (answers['claims:mine'] = () => new Response('{"code":"x"}', { status: 401 })), 'Sign-in did not work.'],
    ['?code=abc', () => (answers['claims:mine'] = success({ signedIn: false, name: null })), 'Sign-in did not work.'],
  ];
  const good = workos;
  for (const [search, breakIt, message] of failures) {
    workos = good;
    answers = {};
    await leave();
    breakIt();
    await load({ search });
    expect(status(), search).toContain(message);
    expect(location.href).toBe(HOME);
    expect(sessionStorage.length).toBe(0);
    expect($('#nickname').value).toBe('Shark');
    calls = [];
    await click(button('Save'));
    expect($('.result').textContent).toContain('listed as Shark');
    expect(calls.map((c) => c.token)).toEqual([undefined]);
  }
});

test('a code that this tab did not ask for is ignored', async () => {
  await load({ search: '?code=stolen' });
  expect([loads, toWorkos().length]).toEqual([0, 0]);
  expect($('.result')).toBe(null);
  expect($('textarea')).not.toBe(null);
});

test('the package failing to load is only a message', async () => {
  await load();
  await finishGame();
  const broken = createAccount({ apiUrl: API, game, loadAuthKit: () => Promise.reject(new TypeError('no chunk')) });
  await broken.signIn(CLIENT, 'game', 'Shark');
  expect(broken.getState()).toMatchObject({ signedIn: false, busy: false, message: expect.stringContaining('did not start') });
  expect(sessionStorage.length).toBe(0);
});

test('a name somebody else has: said so, and another one can be claimed', async () => {
  await leave();
  answers['claims:claim'] = success({ ok: false, code: 'name_claimed', message: 'A signed-in player has claimed that name.' });
  await load({ search: '?code=abc' });
  expect(status()).toBe('A signed-in player has claimed that name.');
  expect(calls.some((c) => c.body?.includes('games:setNickname'))).toBe(false);
  answers = {};
  await type('#nickname', 'Whale');
  await click(button('Claim this name'));
  expect($('.result').textContent).toContain('listed as Whale');
});

test('a player with a claimed name puts it on the next game, releases it and signs out', async () => {
  claimed = 'Shark';
  await leave('');
  await load({ search: '?code=abc' });
  expect($('.result .claim').textContent).toContain('Your claimed name: Shark');
  await click(button('Use it for this game'));
  expect($('.result').textContent).toContain('listed as Shark');
  expect(calls.at(-1).token).toBe(`Bearer ${TOKEN}`);
  expect(button('Use it for this game')).toBe(undefined);

  await click(button('Release it'));
  expect(claimed).toBe('Shark'); // asked first
  await click(button('Yes, release it'));
  expect(claimed).toBe(null);
  expect(status()).toContain('the record is deleted');

  calls = [];
  await click(button('Sign out'));
  expect(status()).toBe('You are signed out.');
  expect(button(CLAIM_GAME)).not.toBe(undefined);
  expect(calls.map((c) => c.url)).toEqual(['https://api.workos.com/user_management/sessions/logout?session_id=session_1']);
  expect($('.lesson')).not.toBe(null); // still on the page
});

test('at the board: not in the middle of a game; otherwise a claim without a game', async () => {
  await load();
  await act(async () => void (await game.send('Hello')));
  expect(button(CLAIM_BOARD, '#leaderboard')).toBe(undefined);
  expect($('#leaderboard .claim').textContent).toContain('finish your game first');

  await load();
  await click(button(CLAIM_BOARD, '#leaderboard'));
  expect(JSON.parse(sessionStorage.getItem('con-my-agent-sign-in')).game).toBe(null);
  await load({ search: '?code=abc' });
  expect($('.result')).toBe(null);
  expect(status('#leaderboard')).toBe('You are signed in.');
  await type('#claim-name', 'Shark');
  await click(button('Claim', '#leaderboard'));
  expect($('#leaderboard .claim').textContent).toContain('Your claimed name: Shark');
  expect(calls.some((c) => c.body?.includes('games:setNickname'))).toBe(false);
});
