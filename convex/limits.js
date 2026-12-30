// Rate limits (fixed windows) and the anonymous visitor id. Everything here runs
// inside the caller's mutation, so checking and counting are one transaction.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const FOREVER = Number.MAX_SAFE_INTEGER;

// Model requests a day, for everyone together.
export function dailyCap() {
  const cap = Number(process.env.DAILY_REQUEST_CAP || 180);
  return Number.isFinite(cap) && cap >= 0 ? cap : 0;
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

export async function isFull(ctx, rule) {
  return (await read(ctx, rule)).count >= rule.limit;
}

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
