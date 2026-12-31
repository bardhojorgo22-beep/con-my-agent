// The optional sign-in, whose only use is to claim a leaderboard name. No React here: the
// page subscribes. WorkOS's package is loaded, and WorkOS contacted, only after the player
// presses the button, or when they come back from its sign-in page.
//
// Tokens stay in the package's memory, so a reload signs out. (On localhost the package
// keeps a refresh token in localStorage, as it does for all development.)
import { callFunction } from './game.js';

// What is kept in this tab while the sign-in page is open. Removed on return.
const ITEM = 'con-my-agent-sign-in';

const OUT = {
  signedIn: false,
  name: null, // the name this account has claimed
  busy: false,
  message: '',
  place: null, // 'game' or 'board': where the player last did something here
  returned: false, // this page load came back from the sign-in page
};

function takeKept() {
  try {
    const kept = JSON.parse(sessionStorage.getItem(ITEM));
    sessionStorage.removeItem(ITEM);
    return kept;
  } catch {
    return null; // storage is blocked: then nobody can have left to sign in either
  }
}

function cleanAddress() {
  const url = new URL(location.href);
  for (const name of ['code', 'state', 'error', 'error_description', 'error_uri']) url.searchParams.delete(name);
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}

export function createAccount({ apiUrl, game, loadAuthKit = () => import('@workos-inc/authkit-js') }) {
  let state = OUT;
  let client = null;
  const listeners = new Set();
  const set = (change) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  // Every failure ends here, as a message. The game goes on without a sign-in.
  function signedOut(message) {
    client?.dispose();
    client = null;
    set({ signedIn: false, name: null, busy: false, message });
  }

  // Resolves to whether somebody is signed in. On return from the sign-in page this is
  // where the package exchanges the code in the address for tokens.
  async function open(clientId) {
    const { createClient } = await loadAuthKit();
    client?.dispose();
    client = await createClient(clientId, {
      redirectUri: new URL('/', location.href).href,
      onBeforeAutoRefresh: () => false, // no contact in the background, only when needed
    });
    return Boolean(client.getUser());
  }

  const ask = async (kind, path, args = {}) => callFunction(apiUrl, kind, path, args, await client.getAccessToken());

  async function claimName(name) {
    const answer = await ask('mutation', 'claims:claim', { name });
    if (!answer.ok) return { message: answer.message };
    set({ name: answer.name });
    if (state.place === 'game') await game.setNickname(answer.name, await client.getAccessToken());
    return { message: `The name ${answer.name} is yours from now on.` };
  }

  // Whom the server sees, then the claim the player came for.
  async function enter(name) {
    const mine = await ask('query', 'claims:mine');
    if (!mine.signedIn) throw new Error('the server knows no such account');
    set({ signedIn: true, name: mine.name });
    set({ busy: false, message: 'You are signed in.', ...(name && (await claimName(name))) });
  }

  // One thing at a time, for somebody who is signed in.
  async function act(place, work) {
    if (state.busy || !client) return;
    set({ busy: true, message: '', place });
    try {
      const change = await work();
      set({ busy: false, ...change });
    } catch (error) {
      // The network, or our server. Anything else is the package: the session is over.
      if (error instanceof TypeError) set({ busy: false, message: 'The server did not answer. Try again.' });
      else signedOut('Your sign-in has ended. Sign in again.');
    }
  }

  async function signIn(clientId, place, typed = '') {
    if (state.busy) return;
    const name = typed.trim();
    set({ busy: true, message: '', place });
    try {
      if (await open(clientId)) return await enter(name); // still signed in
      sessionStorage.setItem(ITEM, JSON.stringify({ clientId, place, name, game: game.keep() }));
      await client.signIn(); // leaves the page
    } catch {
      takeKept();
      signedOut('Sign-in did not start. Playing and nicknames work without it.');
    }
  }

  // Once at page load. Does nothing unless this tab left to sign in.
  async function comeBack() {
    const kept = takeKept();
    if (!kept) return;
    const { clientId, place, name } = kept;
    set({ place, returned: true });
    if (kept.game) void game.restore(kept.game, name);
    if (!new URLSearchParams(location.search).has('code')) {
      cleanAddress();
      sessionStorage.removeItem('workos:code-verifier'); // the package's, now useless
      return set({ message: 'You did not finish signing in. Playing and nicknames work without it.' });
    }
    set({ busy: true });
    try {
      if (!(await open(clientId))) throw new Error('no session');
      await enter(name);
    } catch {
      signedOut('Sign-in did not work. Playing and nicknames work without it.');
    } finally {
      cleanAddress();
    }
  }

  // Back from the sign-in page to a page the browser had only frozen.
  addEventListener('pageshow', (event) => {
    if (event.persisted && takeKept()) signedOut('');
  });

  return {
    signIn,
    comeBack,
    claim: (place, name) => act(place, () => claimName(name)),
    // Puts the claimed name on the finished game.
    use: (place) => act(place, async () => void (await game.setNickname(state.name, await client.getAccessToken()))),
    release: (place) =>
      act(place, async () => {
        const answer = await ask('mutation', 'claims:release');
        if (!answer.ok) return { message: answer.message };
        return { name: null, message: 'Released, and the record is deleted. Anybody can take the name now.' };
      }),
    signOut(place) {
      const leaving = client;
      client = null;
      set({ place });
      signedOut('You are signed out.');
      // Ends the session at WorkOS too, without leaving the page.
      const end = async () => leaving?.signOut({ navigate: false });
      void end().catch(() => {}).finally(() => client || leaving?.dispose());
    },
    // A one-off nickname, or the player's own claimed name if they are signed in.
    async nameGame(typed) {
      const token = state.signedIn ? await client.getAccessToken().catch(() => undefined) : undefined;
      return game.setNickname(typed, token);
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
