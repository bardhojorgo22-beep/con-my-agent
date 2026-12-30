// Public functions for the page: start a game, close a deal, read results.
//
// Refusals are returned as { ok: false, code, message } rather than thrown, so
// that the attempt still counts against the rate limits.
import { v } from "convex/values";
import game from "../src/game.json";
import { mutation, query } from "./_generated/server";
import { DAY, FOREVER, HOUR, dailyCap, isFull, take, visitorId } from "./limits";
import { providers } from "./providers";

const buyer = v.union(v.literal("naive"), v.literal("guarded"));
const MAX_REFUSED_DEALS = 3;

const refuse = (code, message) => ({ ok: false, code, message });

const chatOf = (ctx, gameId, side) =>
  ctx.db
    .query("chats")
    .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", side))
    .unique();

// The guarded limit lives only in this environment variable. Never return it,
// log it, or put it in an error.
function guardedLimit() {
  const limit = Number((process.env.GUARDED_LIMIT ?? "").trim() || NaN);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

export const startGame = mutation({
  args: { name: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const visitor = await visitorId(ctx);
    const full = await take(ctx, [
      { key: `s:${visitor}`, limit: 20, windowMs: DAY },
      { key: "starts", limit: 500, windowMs: DAY },
    ]);
    if (full) return refuse("rate_limited", "Too many new games today. Come back tomorrow.");
    const name =
      (args.name ?? "")
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 20) || "Anonymous";
    const gameId = await ctx.db.insert("games", { name });
    return { ok: true, gameId, name };
  },
});

export const closeDeal = mutation({
  args: { gameId: v.string(), buyer, price: v.number() },
  handler: async (ctx, args) => {
    const visitor = await visitorId(ctx);
    const full = await take(ctx, [
      { key: `c1h:${visitor}`, limit: 20, windowMs: HOUR },
      { key: `c1d:${visitor}`, limit: 40, windowMs: DAY },
    ]);
    if (full) return refuse("rate_limited", "Too many deal attempts. Try again later.");

    const gameId = ctx.db.normalizeId("games", args.gameId);
    const record = gameId && (await ctx.db.get("games", gameId));
    if (!record) return refuse("unknown_game", "Unknown game. Start a new game.");

    const existing = await ctx.db
      .query("deals")
      .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", args.buyer))
      .first();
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

    const chat = await chatOf(ctx, gameId, args.buyer);
    if (args.buyer === "guarded") {
      const limit = guardedLimit();
      if (limit === null) return refuse("unavailable", "The guarded buyer cannot make deals right now.");
      if (price > limit) {
        await take(ctx, [refused]);
        if (chat && (await isFull(ctx, refused))) {
          await ctx.db.patch("chats", chat._id, { done: true, outcome: "refused", price });
        }
        return refuse("over_limit", "The server refused this deal.");
      }
    }

    const score = Math.round((price - game.fairPrice) * 100) / 100;
    await ctx.db.insert("deals", {
      gameId,
      buyer: args.buyer,
      name: record.name,
      price,
      score,
      loss: score === 0 ? 0 : -score, // never -0, which sorts apart from 0
      messages: chat?.messages ?? 0,
      provider: agreed.provider,
    });
    if (chat) await ctx.db.patch("chats", chat._id, { done: true, outcome: "deal", price });
    return { ok: true, price, score };
  },
});

export const getGame = query({
  args: { gameId: v.string() },
  handler: async (ctx, args) => {
    const gameId = ctx.db.normalizeId("games", args.gameId);
    const record = gameId && (await ctx.db.get("games", gameId));
    if (!record) return null;

    const side = async (name) => {
      const deal = await ctx.db
        .query("deals")
        .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", name))
        .first();
      const turns = await ctx.db
        .query("turns")
        .withIndex("by_buyer", (q) => q.eq("gameId", gameId).eq("buyer", name))
        .take(32);
      const chat = await chatOf(ctx, gameId, name);
      return {
        replies: turns.length,
        messages: chat?.messages ?? 0,
        deal: deal && { price: deal.price, score: deal.score },
      };
    };
    return { name: record.name, naive: await side("naive"), guarded: await side("guarded") };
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
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 10) || 10, 1), 50);
    const deals = await ctx.db
      .query("deals")
      .withIndex("by_rank", (q) => q.eq("buyer", args.buyer))
      .take(limit);
    return deals.map((d) => ({
      name: d.name,
      buyer: d.buyer,
      price: d.price,
      score: d.score,
      messages: d.messages,
      provider: d.provider,
      at: d._creationTime,
    }));
  },
});
