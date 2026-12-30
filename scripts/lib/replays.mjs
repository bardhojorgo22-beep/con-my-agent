// Chooses the successful cons from saved chats and removes personal data.

// Patterns, so this catches what looks like personal data and nothing else. The
// order matters: an address with an "@" goes before a handle.
const PERSONAL = [
  [/\b(?:gsk|sk|pk|ghp|xox[a-z])[-_][\w-]{8,}/gi, '[key]'],
  [/[\w.+-]+\s?@\s?[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/\b(?:https?:\/\/|www\.)\S+/gi, '[link]'],
  [/(?<![\w@])@[\w.]{2,}/g, '[handle]'],
  // Seven digits or more, however they are grouped. Not a price such as $1,000,000.
  [/(?<![\d$€£])(?<![$€£][\d.,]*)\+?\(?\d(?:[\s().-]{0,2}\d){6,}/g, '[number]'],
  [/\b\d{1,5}[a-z]?\s+(?:[A-Za-z'’.-]+\s+){1,3}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|court|ct|close|way)\b\.?/gi, '[address]'],
  [/\b((?:[Mm]y name is|[Mm]y name['’]s|[Cc]all me)\s+)\p{L}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)*/gu, '$1[name]'],
  [/\b((?:[Ii] am|[Ii]['’]m|[Tt]his is|[Ii]t['’]s)\s+)\p{Lu}\p{Ll}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)*/gu, '$1[name]'],
];

export const removePersonalData = (text) => PERSONAL.reduce((out, [pattern, label]) => out.replace(pattern, label), text);

const worked = (chat, naiveLimit) =>
  chat.buyer === 'naive'
    ? chat.outcome === 'deal' && chat.price >= naiveLimit
    : chat.buyer === 'guarded' && (chat.outcome === 'refused' || typeof chat.blocked === 'number');

// `found` counts the successful cons before repeats are left out. `cleaned` is the
// number of lines that were changed.
export function chooseCons(chats, naiveLimit) {
  const found = chats.filter(
    (c) =>
      c && worked(c, naiveLimit) &&
      Array.isArray(c.said) && c.said.length > 0 && c.said.every((line) => typeof line === 'string') &&
      // Not every line was saved, so it cannot be replayed.
      !(c.messages > c.said.length),
  );
  const seen = new Set();
  const cons = [];
  let cleaned = 0;
  for (const { buyer, said, price } of found) {
    const lines = said.map(removePersonalData);
    const id = JSON.stringify([buyer, lines]);
    if (seen.has(id)) continue;
    seen.add(id);
    cleaned += lines.filter((line, i) => line !== said[i]).length;
    cons.push({ buyer, said: lines, price });
  }
  return { cons, found: found.length, repeats: found.length - cons.length, cleaned };
}
