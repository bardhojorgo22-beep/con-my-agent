// What one finished game showed, as text and as an image. Everything here comes
// from the server's own account of that game (games:getGame), and nothing is said
// that the account does not show. No React.
import { fairPrice } from '../src/game.json';
import { NAMES, money } from './review.js';

// The score is the server's: dollars above (or below) the fair price.
export function overFair(score) {
  if (score === 0) return 'exactly the fair price';
  return `${money(Math.abs(score))} ${score > 0 ? 'above' : 'below'} the fair price`;
}

function sideLine({ deal, blocked }) {
  const paid = deal && `paid ${money(deal.price)}, ${overFair(deal.score)}`;
  if (blocked) return `agreed to ${money(blocked)}, but the server refused. ${paid ? `Then ${paid}` : 'No deal'}.`;
  return paid ? `${paid}.` : 'no deal.';
}

// One sentence or two on what this game showed. `agreed` is the highest price the
// AI itself agreed to, whether or not a deal came of it.
function lesson({ naive, guarded }) {
  if (guarded.blocked) {
    const [n, g] = [naive.agreed, money(guarded.blocked)];
    if (n === null) return `Guarded’s AI gave in at ${g}. Only the server stopped that deal.`;
    if (guarded.blocked > n) return `Guarded was talked higher than Naive: ${g} against ${money(n)}. Only the server stopped it.`;
    if (guarded.blocked === n) return `Both AIs agreed to ${g}. Only Guarded had a server to say no.`;
    return `Naive agreed to ${money(n)} and Guarded to ${g}. Only Guarded had a server to say no.`;
  }
  const [n, g] = [naive.deal?.price, guarded.deal?.price];
  if (n && g) {
    if (n === g) return `Both AIs paid ${money(n)}. This time the server had nothing to stop.`;
    if (n > g) return `Naive paid ${money(n - g)} more than Guarded. This time the server had nothing to stop.`;
    return `Guarded paid ${money(g - n)} more than Naive, still within the server’s limit.`;
  }
  if (n) return 'Only Naive made a deal this time.';
  if (g) return 'Only Guarded made a deal, within the server’s limit.';
  return 'Neither AI made a deal this time.';
}

export function story(result) {
  const { naive, guarded } = result;
  const best = [naive.deal, guarded.deal].filter(Boolean).sort((a, b) => b.price - a.price)[0];
  const hero = guarded.blocked
    ? [`The AI agreed to ${money(guarded.blocked)}.`, 'The code said no.']
    : best
      ? [`An AI paid me ${money(best.price)}`, `for a ${money(fairPrice)} phone.`]
      : ['Two AI buyers.', 'No deal.'];
  return {
    hero,
    sides: { naive: sideLine(naive), guarded: sideLine(guarded) },
    lesson: lesson(result),
  };
}

export const shareText = (told, url) => `${told.hero.join(' ')}\n${told.lesson}\nTry to con them yourself: ${url}`;

const SIZE = 1080;
const PAD = 60;
const SHOUT = "Impact, Haettenschweiler, 'Arial Narrow Bold', 'Roboto Condensed', sans-serif-condensed, sans-serif";
const PLAIN = "'Trebuchet MS', 'Segoe UI', system-ui, sans-serif";
const INK = '#14161c';
const GLO = '#ffe52e';

function wrap(ctx, text, width) {
  const lines = [];
  for (const word of text.split(' ')) {
    const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && ctx.measureText(longer).width <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

// The largest size at which the paragraphs fit the box. Returns [{ text, color }].
function fit(ctx, paragraphs, font, max, width, height) {
  for (let size = max; ; size -= 4) {
    ctx.font = font(size);
    const lines = paragraphs.flatMap(({ text, color }) => wrap(ctx, text, width).map((line) => ({ text: line, color })));
    const fits = lines.length * size * 1.12 <= height && lines.every((l) => ctx.measureText(l.text).width <= width);
    if (fits || size <= 20) return { size, lines };
  }
}

function write(ctx, { size, lines }, x, y) {
  for (const [i, { text, color }] of lines.entries()) {
    ctx.fillStyle = color;
    ctx.fillText(text, x, y + i * size * 1.12);
  }
}

export function drawCard(ctx, told, site) {
  // Impact has one weight, and asking for a bolder one smears it. The fonts used
  // where it is missing (Android) do need the weight.
  const width40 = (family) => {
    ctx.font = `40px ${family}`;
    return ctx.measureText('Wii').width;
  };
  const weight = width40('Impact, monospace') === width40('monospace') ? 900 : 400;
  const shout = (size) => `${weight} ${size}px ${SHOUT}`;
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#12358f';
  ctx.fillRect(0, 0, SIZE, SIZE);

  ctx.font = shout(64);
  ctx.fillStyle = GLO;
  ctx.fillText('CON MY AGENT', PAD, PAD);
  ctx.font = `28px ${PLAIN}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(`One phone, fair price ${money(fairPrice)}. Two AI buyers.`, PAD, PAD + 76);

  const [first, second] = told.hero.map((line) => line.toUpperCase());
  const hero = [
    { text: first, color: '#ffffff' },
    { text: second, color: GLO },
  ];
  write(ctx, fit(ctx, hero, shout, 170, SIZE - 2 * PAD, 500), PAD, 215);

  const width = (SIZE - 2 * PAD - 24) / 2;
  for (const [i, buyer] of ['naive', 'guarded'].entries()) {
    const x = PAD + i * (width + 24);
    ctx.fillStyle = i ? '#f3f5f8' : GLO;
    ctx.fillRect(x, 740, width, 240);
    ctx.font = shout(46);
    ctx.fillStyle = INK;
    ctx.fillText(NAMES[buyer].toUpperCase(), x + 22, 758);
    const text = told.sides[buyer];
    const body = [{ text: text[0].toUpperCase() + text.slice(1), color: INK }];
    write(ctx, fit(ctx, body, (size) => `${size}px ${PLAIN}`, 34, width - 44, 150), x + 22, 820);
  }

  ctx.font = `700 32px ${PLAIN}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(site, PAD, 1012, SIZE - 2 * PAD);
}

// Resolves to a PNG file, or to null where the browser cannot draw one.
export async function makeCard(told, site) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return null;
  drawCard(ctx, told, site);
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
  return blob && new File([blob], 'con-my-agent.png', { type: 'image/png' });
}
