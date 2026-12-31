// Checks a leaderboard nickname. Pure: no database. Basic by design: it stops
// links, contact details and common slurs, not a determined person.

export const MAX_NICKNAME = 20;

// No dots, slashes, colons or @, so no working link or email address fits.
const ALLOWED = /^[\p{L}\p{M}\p{N} _'’!-]+$/u;
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;
const LINK = /https?|\bwww|\bdot\s(?:com|net|org|io|gg|co|xyz)\b|\s(?:com|net|org)$/i;

// This list only exists to block these words. The first pattern is refused
// anywhere, also inside other words; the second only as a whole word, because
// harmless words contain them ("raccoon", "spicy", "Pakistan").
const ANYWHERE =
  /n[i]+g{2,}(?:e+r|a|u+h)|f+a+g{2,}[oi]+t|trann(?:y|ie)|raghead|towelhead|wetback|jigaboo|chingchong|hitler|siegheil/;
const WHOLE_WORD =
  /^(?:nig|fag|kike|spic|spick|coon|chink|gook|paki|dyke|beaner|gypo|retard|retarded|cunt|nazi|rapist|rape|kkk)s?$/;

const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", 9: "g", "!": "i" };

function hasSlur(name) {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  // Digits read as letters ("n1ce"), and digits left out ("nice99").
  return [plain.replace(/[\d!]/g, (c) => LEET[c] ?? " "), plain.replace(/[\d!]/g, " ")].some((text) => {
    const words = text.split(/[^\p{L}]+/u).filter(Boolean);
    const joined = words.join("");
    return ANYWHERE.test(joined) || [...words, joined].some((word) => WHOLE_WORD.test(word));
  });
}

// Names with the same key are the same name to a claim (claims.js): capitals and spaces do
// not count.
export const nameKey = (name) => name.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

const bad = (code, message) => ({ ok: false, code, message });

// Returns { ok: true, name } or { ok: false, code, message }.
export function checkNickname(typed) {
  const name = typed.slice(0, 200).normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!name) return bad("bad_nickname", "Type a nickname first.");
  if ([...name].length > MAX_NICKNAME) return bad("bad_nickname", `Use ${MAX_NICKNAME} characters at most.`);
  if (LINK.test(name)) return bad("bad_nickname", "No links, please.");
  if (!ALLOWED.test(name) || INVISIBLE.test(name) || !/[\p{L}\p{N}]/u.test(name) || /\p{M}{3}/u.test(name)) {
    return bad("bad_nickname", "Use only letters, numbers, spaces and _ - ' !");
  }
  if (name.replace(/\D/g, "").length >= 7) return bad("bad_nickname", "That looks like a phone number. Pick a made-up name.");
  if (hasSlur(name)) return bad("bad_nickname", "Pick another nickname.");
  return { ok: true, name };
}
