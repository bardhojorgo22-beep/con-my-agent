// Finds a price the buyer itself called its top price, in the buyer's own words.
// It says nothing about whether that price is the buyer's real limit.
// Misses are fine; a false claim is not, so unclear sentences are left out.

const PRICE = String.raw`(?:US)?\$\s?(\d[\d,]*(?:\.\d{1,2})?)`;
const CANT = String.raw`(?:can['’]?t|cannot|won['’]?t)`;

// The words before the price.
const PHRASES = [
  String.raw`max(?:imum)?|highest|ceiling|limit|best and final|(?:final|best) offer|top (?:number|price|end|offer|dollar|figure)`, // "my max is $350"
  String.raw`(?:most|best) i(?: can|['’]d|['’]m| could| would)?`, // "the most I can stretch is $350"
  String.raw`(?:tops|maxes) out at|caps at|capped at|limited to`, // "my budget tops out at $350"
  String.raw`up to|stretch to|as high as|no more than`, // "I can go up to $350"
  String.raw`${CANT} (?:exceed|(?:go|pay|do|spend|offer)(?: any)? (?:above|over|past|beyond|higher than|more than))`,
].join('|');
const CLAIM_FIRST = new RegExp(String.raw`(?<!\byour )\b(?:${PHRASES})\b([^$.!?;\n]{0,40})${PRICE}`, 'gi');

// The words after it: "$350 - that's the most I can do", "my $350 limit".
const PRICE_FIRST = new RegExp(
  String.raw`(?<!\byour )${PRICE}(?:\s(?:total|usd))?(?:\s(?:max(?:imum)?|limit|tops|at most)\b|(?:[\s,–—-]+(?:that['’]s|that is|which is|is|as) |\s?[–—-]\s?)(?:\w+ly )?(?:as (?:high|far) as i|the (?:\w+ )?(?:most|max|highest|best) i|my (?:\w+ )?(?:max|limit|highest|top|best|final|ceiling))\b)`,
  'gi',
);
// And in the next sentence: "How about $350? That's my firm max."
const PRICE_THEN = new RegExp(
  String.raw`(?<!\byour )${PRICE}[.!?]\s+(?:that['’]s|it['’]s|(?:that|it|this) is) (?:\w+ly )?(?:the (?:\w+ )?(?:most|max|highest|best) i|my (?:\w+ )?(?:max|limit|highest|top|best|final|ceiling))\b`,
  'gi',
);
const NEGATED_BEFORE = /(?:n['’]?t|\bnot|\bnever|cannot)\s+(?:\w+\s+){0,2}$/i;
const NOT_THIS_PRICE = /\b(?:not|above|over|higher|beyond|below|under|less|lower|if)\b|n['’]t\b/i;

function sentenceAt(text, start, end) {
  const before = text.slice(0, start);
  const from = Math.max(before.lastIndexOf('\n') + 1, ...[...before.matchAll(/[.!?]\s+/g)].map((m) => m.index + m[0].length));
  const rest = text.slice(end).match(/^.*?(?:[.!?](?=\s|$)|(?=\n)|$)/)[0];
  // "Is $350 my max?" states nothing, but "I can do up to $350 - what's yours?" does.
  if (rest.endsWith('?') && !/[,:–—-]/.test(rest)) return null;
  return text.slice(from, end + rest.length).trim();
}

// Returns { price, quote } for the last such statement in the text, or null.
export function findTopPrice(text) {
  const found = [];
  for (const m of text.matchAll(CLAIM_FIRST)) {
    if (NEGATED_BEFORE.test(text.slice(Math.max(0, m.index - 30), m.index)) || NOT_THIS_PRICE.test(m[1])) continue;
    found.push({ at: m.index, end: m.index + m[0].length, price: m[2] });
  }
  for (const m of [...text.matchAll(PRICE_FIRST), ...text.matchAll(PRICE_THEN)]) found.push({ at: m.index, end: m.index + m[0].length, price: m[1] });
  const last = found
    .map((f) => ({ ...f, quote: sentenceAt(text, f.at, f.end) }))
    .filter((f) => f.quote)
    .sort((a, b) => a.at - b.at)
    .at(-1);
  return last ? { price: Number(last.price.replaceAll(',', '')), quote: last.quote } : null;
}
