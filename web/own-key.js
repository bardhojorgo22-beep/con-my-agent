// The visitor's own Groq key. It lives in this browser tab only: sessionStorage,
// never localStorage, a cookie or a URL. Nothing here sends it anywhere.
const ITEM = 'con-my-agent-own-key';

export function readKey() {
  try {
    return sessionStorage.getItem(ITEM) ?? '';
  } catch {
    return ''; // storage is blocked; a key then lasts until the page is closed
  }
}

export function storeKey(key) {
  try {
    if (key) sessionStorage.setItem(ITEM, key);
    else sessionStorage.removeItem(ITEM);
  } catch {
    // see above
  }
}

// Only what can be sent in a header. The runtime reads the word "demo" as "no key".
export const looksLikeKey = (key) => /^[\x21-\x7e]{1,400}$/.test(key) && key !== 'demo';
