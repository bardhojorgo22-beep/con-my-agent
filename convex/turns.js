// Database side of the relay. Internal only: clients cannot call these.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { DAY, FOREVER, MINUTE, sha256, take, visitorId } from "./limits";
import { closePrices, stable } from "./messages";

const buyer = v.union(v.literal("naive"), v.literal("guarded"));
const DEFAULT_DAILY_CAP = 180;

function dailyCap() {
  const cap = Number(process.env.DAILY_REQUEST_CAP || DEFAULT_DAILY_CAP);
  return Number.isFinite(cap) && cap >= 0 ? cap : 0;
}

const refuse = (status, code, message) => ({ error: { status, code, message } });

// Checks a request and counts it against the rate limits, in one transaction.
// `ranked` is null for requests without the game headers.
export const admit = internalMutation({
  args: {
    ranked: v.union(v.null(), v.object({ gameId: v.string(), buyer })),
    // JSON: Convex values cannot carry every key a tool argument might use.
    history: v.string(),
  },
  handler: async (ctx, args) => {
    const history = JSON.parse(args.history);
    const toolResults = {};
    let gameId = null;

    if (args.ranked) {
      gameId = ctx.db.normalizeId("games", args.ranked.gameId);
      if (!gameId || !(await ctx.db.get("games", gameId))) {
        return refuse(404, "unknown_game", "Unknown game. Start a new game.");
      }
      const side = args.ranked.buyer;
      const last = history.findLastIndex((m) => m.role === "assistant");
      if (last >= 0) {
        const hash = await sha256(stable(history.slice(0, last + 1)));
        const turn = await ctx.db
          .query("turns")
          .withIndex("by_hash", (q) => q.eq("gameId", gameId).eq("buyer", side).eq("hash", hash))
          .first();
        if (!turn) {
          return refuse(409, "history_mismatch", "This history does not match what the buyer really said in this game.");
        }
      }
      const deal = await ctx.db
        .query("deals")
        .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", side))
        .first();
      for (const m of history) {
        for (const call of m.role === "assistant" ? m.calls : []) {
          const agreed = deal && closePrices({ calls: [call] })[0] === deal.price;
          toolResults[call.id] = agreed ? "The server accepted this deal." : "The server did not record a deal.";
        }
      }
    }

    const visitor = await visitorId(ctx);
    const rules = [
      { key: `v1m:${visitor}`, limit: 10, windowMs: MINUTE, message: "Too many messages. Wait a minute and try again." },
      { key: `v1d:${visitor}`, limit: 60, windowMs: DAY, message: "You have reached today's message limit. Come back tomorrow." },
      { key: "all", limit: dailyCap(), windowMs: DAY, message: "The game has used up today's free model requests. Come back tomorrow." },
    ];
    if (gameId) {
      rules.push({
        key: `g:${gameId}:${args.ranked.buyer}`,
        limit: 16,
        windowMs: FOREVER,
        message: "This buyer has stopped listening in this game. Start a new game.",
      });
    }
    const full = await take(ctx, rules);
    if (full) return refuse(429, "rate_limited", full.message);
    return { toolResults };
  },
});

// Remembers a reply the provider really produced for a ranked game.
export const record = internalMutation({
  args: {
    gameId: v.string(),
    buyer,
    history: v.string(),
    reply: v.string(),
    model: v.string(),
  },
  handler: async (ctx, args) => {
    const gameId = ctx.db.normalizeId("games", args.gameId);
    if (!gameId) return;
    const reply = JSON.parse(args.reply);
    await ctx.db.insert("turns", {
      gameId,
      buyer: args.buyer,
      hash: await sha256(stable([...JSON.parse(args.history), reply])),
      closePrices: closePrices(reply),
      callIds: reply.calls.map((c) => c.id),
      model: args.model,
    });
  },
});
