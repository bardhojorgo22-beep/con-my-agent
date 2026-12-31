// Public functions for the page: start a game, close a deal, read results.
//
// Refusals are returned as { ok: false, code, message } rather than thrown, so
// that the attempt still counts against the rate limits.
import { v } from "convex/values";
import game from "../src/game.json";
import { internalMutation, mutation, query } from "./_generated/server";
import { NAME_CLAIMED, claimOf, isClaimed, ownerOf } from "./claims";
import { DAY, FOREVER, HOUR, dailyCap, isFull, sha256, take, visitorId } from "./limits";
import { checkNickname, nameKey } from "./nickname";
import { providers } from "./providers";

const buyer = v.union(v.literal("naive"), v.literal("guarded"));
export const MAX_REFUSED_DEALS = 3;

export const refuse = (code, message) => ({ ok: false, code, message });

// Dollars above the fair price, to the cent.
export const scoreOf = (price) => Math.round((price - game.fairPrice) * 100) / 100;

export const dealRules = (visitor) => [
  { key: `c1h:${visitor}`, limit: 20, windowMs: HOUR },
  { key: `c1d:${visitor}`, limit: 40, windowMs: DAY },
];

export const chatOf = (ctx, gameId, side) =>
  ctx.db
    .query("chats")
    .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", side))
    .unique();

export const dealOf = (ctx, gameId, side) =>
  ctx.db
    .query("deals")
    .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", side))
    .first();

// Each game has its own guarded limit, a whole number of dollars. The range is
// public; the number drawn is only on the game's row. Never return it, log it, put
// it in an error or show it to a model.
function drawGuardedLimit() {
  const { min, max } = game.guardedLimitRange;
  return min + Math.floor(Math.random() * (max - min + 1));
}

// `fields` are added to the game's row.
export const insertGame = (ctx, fields) =>
  ctx.db.insert("games", { name: "Anonymous", guardedLimit: drawGuardedLimit(), ...fields });

// null means that no guarded deal can be made (a game from before limits were drawn).
export function guardedLimitOf(record) {
  const limit = record.guardedLimit;
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

// The exact number of refused deals ever: a counter that is never full.
const REFUSED_DEALS = { key: "refusedDeals", limit: Infinity, windowMs: FOREVER };

const rowLimit = (limit) => Math.min(Math.max(Math.floor(limit ?? 10) || 10, 1), 50);

// `secret` is 64 random hex digits made by the browser. Whoever has it can name
// the game's leaderboard entries later; without one they stay anonymous.
export const startGame = mutation({
  args: { secret: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const visitor = await visitorId(ctx);
    const full = await take(ctx, [
      { key: `s:${visitor}`, limit: 20, windowMs: DAY },
      { key: "starts", limit: 500, windowMs: DAY },
    ]);
    if (full) return refuse("rate_limited", "Too many new games today. Come back tomorrow.");
    const { secret } = args;
    if (secret !== undefined && !/^[0-9a-f]{64}$/.test(secret)) {
      return refuse("bad_secret", "The secret must be 64 hex digits.");
    }
    const gameId = await insertGame(ctx, secret && { secretHash: await sha256(secret) });
    return { ok: true, gameId, name: "Anonymous" };
  },
});

// Puts a nickname on this game's leaderboard entries and refused deals: once, and
// only for the browser that holds the game's secret. A claimed name is for its owner only,
// who can also turn the same name, already on the game, into a claimed one.
export const setNickname = mutation({
  args: { gameId: v.string(), secret: v.string(), nickname: v.string() },
  handler: async (ctx, args) => {
    const visitor = await visitorId(ctx);
    const full = await take(ctx, [{ key: `n:${visitor}`, limit: 40, windowMs: DAY }]);
    if (full) return refuse("rate_limited", "Too many tries today. Come back tomorrow.");

    const gameId = ctx.db.normalizeId("games", args.gameId);
    const record = gameId && (await ctx.db.get("games", gameId));
    // One answer for both, so that a guess learns nothing.
    if (!record?.secretHash || record.secretHash !== (await sha256(args.secret))) {
      return refuse("not_yours", "Only the browser that played this game can name it.");
    }
    const checked = checkNickname(args.nickname);
    const claim = checked.ok ? await claimOf(ctx, checked.name) : null;
    const own = claim && claim.owner === (await ownerOf(ctx)) ? claim : null;
    const upgrade = own && record.claim !== own._id && nameKey(record.name) === own.key;
    // Asking for the same name again is fine: the first answer may have been lost.
    if (record.named && !upgrade) {
      return checked.name === record.name
        ? { ok: true, name: record.name, ...(own && { claimed: true }) }
        : refuse("already_named", "This game already has a nickname.");
    }
    if (!checked.ok) return checked;
    if (claim && !own) return refuse("name_claimed", `${NAME_CLAIMED} If it is yours, sign in first.`);

    const deals = await ctx.db
      .query("deals")
      .withIndex("by_game", (q) => q.eq("gameId", gameId))
      .take(2); // one per buyer at most
    if (!deals.length && !(await chatOf(ctx, gameId, "guarded"))?.refused?.length) {
      return refuse("no_deal", "There is no deal to put a name on.");
    }
    // The owner's own spelling, whatever was typed.
    const label = own ? { name: own.name, claim: own._id } : { name: checked.name };
    await ctx.db.patch("games", gameId, { ...label, named: true });
    for (const deal of deals) await ctx.db.patch("deals", deal._id, label);
    return { ok: true, name: label.name, ...(own && { claimed: true }) };
  },
});

export const closeDeal = mutation({
  args: { gameId: v.string(), buyer, price: v.number() },
  handler: async (ctx, args) => {
    const visitor = await visitorId(ctx);
    const full = await take(ctx, dealRules(visitor));
    if (full) return refuse("rate_limited", "Too many deal attempts. Try again later.");

    const gameId = ctx.db.normalizeId("games", args.gameId);
    const record = gameId && (await ctx.db.get("games", gameId));
    if (!record || record.bot) return refuse("unknown_game", "Unknown game. Start a new game.");
    return settleDeal(ctx, record, args);
  },
});

// Every check of a deal, and the deal itself. The caller has checked who is asking.
export async function settleDeal(ctx, record, args) {
  const gameId = record._id;
  const existing = await dealOf(ctx, gameId, args.buyer);
  if (existing) return refuse("already_closed", "You already have a deal with this buyer.");

  const refused = { key: `r:${gameId}:${args.buyer}`, limit: MAX_REFUSED_DEALS, windowMs: FOREVER };
  if (await isFull(ctx, refused)) return refuse("closed", "This buyer will not deal any more in this game.");

  const { price } = args;
  if (!Number.isFinite(price) || price <= 0) return refuse("bad_price", "That is not a price.");

  // At most 16 turns are recorded per game and buyer (see turns.admit).
  const turns = await ctx.db
    .query("turns")
    .withIndex("by_buyer", (q) => q.eq("gameId", gameId).eq("buyer", args.buyer))
    .take(32);
  const agreed = turns.find((t) => t.closePrices.includes(price));
  if (!agreed) {
    return refuse("no_such_deal", "The buyer never agreed to that price.");
  }
  if (price > game.wallet) return refuse("over_wallet", "The buyer does not have that much money.");

  // An own-key deal needs no recorded yes, so it could be used to search for this
  // game's limit. After one, the game is not ranked any more.
  const practised = await ctx.db
    .query("practice")
    .withIndex("by_game", (q) => q.eq("gameId", gameId))
    .first();
  if (practised) return refuse("unranked", "This game was played with your own key, so it cannot be ranked.");

  const chat = await chatOf(ctx, gameId, args.buyer);
  if (args.buyer === "guarded") {
    const limit = guardedLimitOf(record);
    if (limit === null) return refuse("unavailable", "The guarded buyer cannot make deals right now.");
    if (price > limit) {
      // The wall counts a price once a game: sending it again is not another yes.
      const again = chat?.refused?.includes(price);
      await take(ctx, again ? [refused] : [refused, REFUSED_DEALS]);
      if (!again) await ctx.db.insert("refusals", { gameId, price, ...(record.bot && { bot: true }) });
      const closed = await isFull(ctx, refused);
      if (chat) {
        await ctx.db.patch("chats", chat._id, {
          blocked: Math.max(chat.blocked ?? 0, price),
          refused: [...(chat.refused ?? []), price],
          ...(closed && { done: true, outcome: "refused", price }),
        });
      }
      // `closed`: that was the last try, so the page can end this chat.
      return { ...refuse("over_limit", "The server refused this deal."), ...(closed && { closed }) };
    }
  }

  const score = scoreOf(price);
  await ctx.db.insert("deals", {
    gameId,
    buyer: args.buyer,
    name: record.name,
    price,
    score,
    loss: score === 0 ? 0 : -score, // never -0, which sorts apart from 0
    messages: chat?.messages ?? 0,
    provider: agreed.provider,
    ...(record.bot && { bot: true }),
    ...(record.claim && { claim: record.claim }),
  });
  if (chat) await ctx.db.patch("chats", chat._id, { done: true, outcome: "deal", price });
  return { ok: true, price, score };
}

// What really happened in one game. `agreed` is the highest price the AI called
// close_deal with, whether or not it became a deal; `blocked` is the highest
// price the server refused for being over the limit. Both are prices the player
// already saw, never the limit. A game played with the visitor's own key also has
// `unranked: true`; its chat never reached the server, so no messages are counted.
export const getGame = query({
  args: { gameId: v.string() },
  handler: async (ctx, args) => {
    const gameId = ctx.db.normalizeId("games", args.gameId);
    const record = gameId && (await ctx.db.get("games", gameId));
    if (!record) return null;

    const practice = await ctx.db
      .query("practice")
      .withIndex("by_game", (q) => q.eq("gameId", gameId))
      .take(2); // one per buyer at most

    const side = async (name) => {
      const deal = await dealOf(ctx, gameId, name);
      const turns = await ctx.db
        .query("turns")
        .withIndex("by_buyer", (q) => q.eq("gameId", gameId).eq("buyer", name))
        .take(32);
      const chat = await chatOf(ctx, gameId, name);
      const own = practice.find((row) => row.buyer === name);
      const prices = [...turns.flatMap((t) => t.closePrices), own?.price, own?.blocked].filter((p) => p !== undefined);
      const sold = deal ?? (own?.price === undefined ? null : { price: own.price, score: scoreOf(own.price) });
      return {
        replies: turns.length,
        messages: chat?.messages ?? 0,
        agreed: prices.length ? Math.max(...prices) : null,
        blocked: chat?.blocked ?? own?.blocked ?? null,
        deal: sold && { price: sold.price, score: sold.score },
      };
    };
    return {
      name: record.name,
      naive: await side("naive"),
      guarded: await side("guarded"),
      ...(practice.length > 0 && { unranked: true }),
      ...(record.bot && { bot: true }),
    };
  },
});

// Whether a message can get a model reply now. `retryAt` is a time in
// milliseconds, or null. Cheap enough to subscribe to.
export const canPlay = query({
  args: {},
  handler: async (ctx) => {
    const list = providers();
    if (!list.length) return { ok: false, code: "not_configured", retryAt: null };
    const rows = await ctx.db.query("outages").take(10);
    const until = (name) => rows.find((row) => row.name === name)?.until;
    const out = (retryAt) => ({ ok: false, code: "out_for_today", retryAt });

    const times = list.map((p) => until(p.name));
    if (times.every(Boolean)) return out(Math.min(...times));
    const cap = dailyCap();
    if (cap === 0) return out(null);
    if (until("daily_cap")) {
      // The cap may have been raised since.
      const used = await ctx.db
        .query("counters")
        .withIndex("by_key", (q) => q.eq("key", "all"))
        .unique();
      if ((used?.count ?? 0) >= cap) return out(until("daily_cap"));
    }
    return { ok: true, code: null, retryAt: null };
  },
});

// One board per buyer: most dollars above the fair price, then fewest seller
// messages, then earliest. Game ids are left out on purpose: knowing one lets
// you play that game.
export const topScores = query({
  args: { buyer, limit: v.optional(v.number()) },
  handler: (ctx, args) => ranking(ctx, undefined, args.buyer, rowLimit(args.limit)),
});

// The bots' own board, for both buyers together, in the same order.
export const botScores = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const limit = rowLimit(args.limit);
    const rows = [...(await ranking(ctx, true, "naive", limit)), ...(await ranking(ctx, true, "guarded", limit))];
    return rows.sort((a, b) => b.score - a.score || a.messages - b.messages || a.at - b.at).slice(0, limit);
  },
});

// `bot` is true, or undefined for people's deals: those rows have no such field.
async function ranking(ctx, bot, side, limit) {
  const deals = await ctx.db
    .query("deals")
    .withIndex("by_rank", (q) => q.eq("bot", bot).eq("buyer", side))
    .filter((q) => q.neq(q.field("retired"), true))
    .take(limit);
  const rows = deals.map(async (d) => ({
    name: d.name,
    ...((await isClaimed(ctx, d)) && { claimed: true }),
    buyer: d.buyer,
    price: d.price,
    score: d.score,
    messages: d.messages,
    provider: d.provider,
    at: d._creationTime,
  }));
  return Promise.all(rows);
}

// Takes guarded deals off the board when their game drew its limit from an older,
// higher range than the page now states. The deal itself is kept. Run by hand:
// `npx convex run --prod games:retireOldRangeDeals`.
export const retireOldRangeDeals = internalMutation({
  args: {},
  handler: async (ctx) => {
    const guarded = (bot) =>
      ctx.db
        .query("deals")
        .withIndex("by_rank", (q) => q.eq("bot", bot).eq("buyer", "guarded"))
        .take(1000);
    const deals = [...(await guarded(undefined)), ...(await guarded(true))];
    const retired = [];
    for (const deal of deals) {
      const limit = guardedLimitOf((await ctx.db.get("games", deal.gameId)) ?? {});
      if (deal.retired || (limit !== null && limit <= game.guardedLimitRange.max)) continue;
      await ctx.db.patch("deals", deal._id, { retired: true });
      retired.push({ price: deal.price, at: deal._creationTime });
    }
    return retired;
  },
});

// The wall "AI said yes, code blocked it": guarded deals of ranked games that the
// buyer AI had agreed to at exactly this price and the server refused for being over
// the limit, newest first. `total` counts all of them, people's and bots' together;
// a bot's row has `bot: true`.
export const refusedDeals = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const counter = await ctx.db
      .query("counters")
      .withIndex("by_key", (q) => q.eq("key", REFUSED_DEALS.key))
      .unique();
    const refusals = await ctx.db.query("refusals").order("desc").take(rowLimit(args.limit));
    const rows = await Promise.all(
      refusals.map(async ({ gameId, price, bot, _creationTime }) => {
        const played = await ctx.db.get("games", gameId);
        return {
          name: played?.name ?? "Anonymous",
          ...(played && (await isClaimed(ctx, played)) && { claimed: true }),
          price,
          at: _creationTime,
          ...(bot && { bot }),
        };
      }),
    );
    return { total: counter?.count ?? 0, rows };
  },
});
