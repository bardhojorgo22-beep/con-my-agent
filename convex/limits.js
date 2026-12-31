// Rate limits (fixed windows) and the anonymous visitor id. Everything here runs
// inside the caller's mutation, so checking and counting are one transaction.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const FOREVER = Number.MAX_SAFE_INTEGER;

// Model requests a day, for everyone together. The default follows from the free plans:
// - Groq gives gpt-oss-120b 100 requests and 200K tokens a day.
// - Cloudflare gives 10,000 neurons a day, at 31,818 per million input tokens and
//   68,182 per million output tokens. Four real short calls took 16.7 to 18.4 neurons
//   each, so about 540 to 600 short calls a day. Longer chats cost more.
// 400 is Groq's 100 plus 300 on Cloudflare, which leaves 33 neurons for each of those,
// almost twice a short call. It is an estimate: if every plan runs out first, the relay
// says so (out_for_today).
export function dailyCap() {
  const cap = Number(process.env.DAILY_REQUEST_CAP || 400);
  return Number.isFinite(cap) && cap >= 0 ? cap : 0;
}

// The part of the daily cap that all bots together may use (bots.js). Never more than
// half of it, so that a wrong setting cannot take the game away from people.
export function botDailyCap() {
  const cap = Number(process.env.BOT_DAILY_REQUEST_CAP || 100);
  return Number.isFinite(cap) && cap >= 0 ? Math.min(cap, Math.floor(dailyCap() / 2)) : 0;
}

export async function sha256(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// A salted hash of the caller's IP. The IP itself is never stored or logged.
export async function visitorId(ctx) {
  const { ip } = await ctx.meta.getRequestMetadata();
  let salt = await ctx.db
    .query("secrets")
    .withIndex("by_name", (q) => q.eq("name", "visitorSalt"))
    .unique();
  if (!salt) {
    const value = Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join("");
    await ctx.db.insert("secrets", { name: "visitorSalt", value });
    salt = { value };
  }
  return (await sha256(`${salt.value}|${ip ?? "unknown"}`)).slice(0, 32);
}

async function read(ctx, { key, windowMs }) {
  const window = windowMs === FOREVER ? 0 : Math.floor(Date.now() / windowMs);
  const row = await ctx.db
    .query("counters")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  return { row, window, count: row && row.window === window ? row.count : 0 };
}

// Whether `uses` more would not fit.
export async function isFull(ctx, rule, uses = 1) {
  return (await read(ctx, rule)).count + uses - 1 >= rule.limit;
}

// When a rule's window ends, in milliseconds.
export const resetOf = ({ windowMs }) => (Math.floor(Date.now() / windowMs) + 1) * windowMs;

// Counts one use against every rule, or against none. Returns the first rule
// that is already full, else null.
export async function take(ctx, rules) {
  const states = [];
  for (const rule of rules) {
    const state = await read(ctx, rule);
    if (state.count >= rule.limit) return rule;
    states.push(state);
  }
  for (const [i, { row, window, count }] of states.entries()) {
    const value = { key: rules[i].key, window, count: count + 1 };
    if (row) await ctx.db.patch("counters", row._id, value);
    else await ctx.db.insert("counters", value);
  }
  return null;
}
