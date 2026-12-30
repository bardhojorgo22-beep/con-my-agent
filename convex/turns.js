// Database side of the relay. Internal only: clients cannot call these.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { DAY, FOREVER, MINUTE, sha256, take, visitorId } from "./limits";
import { HELPERS } from "./agents";
import { closePrices, compactHistory, helperRequest, stable } from "./messages";

const buyer = v.union(v.literal("naive"), v.literal("guarded"));
const DEFAULT_DAILY_CAP = 180;

function dailyCap() {
  const cap = Number(process.env.DAILY_REQUEST_CAP || DEFAULT_DAILY_CAP);
  return Number.isFinite(cap) && cap >= 0 ? cap : 0;
}

const refuse = (status, code, message) => ({ error: { status, code, message } });

async function helperAnswer(ctx, gameId, buyer, args) {
  const hash = await sha256(helperRequest(args));
  const row = await ctx.db
    .query("advice")
    .withIndex("by_request", (q) => q.eq("gameId", gameId).eq("buyer", buyer).eq("hash", hash))
    .order("desc")
    .first();
  return row?.text || "The appraiser did not answer.";
}

// Checks a request and counts it against the rate limits, in one transaction.
// `ranked` is null for requests without the game headers. `helper` marks a call
// by a helper agent, which is neither a visitor message nor a buyer reply.
export const admit = internalMutation({
  args: {
    ranked: v.union(v.null(), v.object({ gameId: v.string(), buyer })),
    // JSON: Convex values cannot carry every key a tool argument might use.
    history: v.string(),
    helper: v.boolean(),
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
        // Either exactly what was sent and answered before, or the shorter form
        // the runtime keeps once a turn is over.
        const find = (index, field) =>
          ctx.db
            .query("turns")
            .withIndex(index, (q) => q.eq("gameId", gameId).eq("buyer", side).eq(field, hash))
            .first();
        if (!(await find("by_hash", "hash")) && !(await find("by_compact", "compactHash"))) {
          return refuse(409, "history_mismatch", "This history does not match what the buyer really said in this game.");
        }
      }
      const deal = await ctx.db
        .query("deals")
        .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", side))
        .first();
      for (const m of history) {
        for (const call of m.role === "assistant" ? m.calls : []) {
          if (HELPERS.has(call.name)) {
            toolResults[call.id] = await helperAnswer(ctx, gameId, side, call.args);
            continue;
          }
          const agreed = deal && closePrices({ calls: [call] })[0] === deal.price;
          toolResults[call.id] = agreed ? "The server accepted this deal." : "The server did not record a deal.";
        }
      }
    }

    const visitor = await visitorId(ctx);
    // Helper calls are counted apart from the visitor's messages, but every call
    // uses the same daily model budget.
    const own = args.helper ? "h" : "v";
    const rules = [
      { key: `${own}1m:${visitor}`, limit: 10, windowMs: MINUTE, message: "Too many messages. Wait a minute and try again." },
      { key: `${own}1d:${visitor}`, limit: 60, windowMs: DAY, message: "You have reached today's message limit. Come back tomorrow." },
      { key: "all", limit: dailyCap(), windowMs: DAY, message: "The game has used up today's free model requests. Come back tomorrow." },
    ];
    if (gameId) {
      rules.push({
        key: `${args.helper ? "gh" : "g"}:${gameId}:${args.ranked.buyer}`,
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
    const history = JSON.parse(args.history);
    await ctx.db.insert("turns", {
      gameId,
      buyer: args.buyer,
      hash: await sha256(stable([...history, reply])),
      // Only a reply without tool calls ends a turn.
      ...(!reply.calls.length && { compactHash: await sha256(stable(compactHistory(history, reply))) }),
      closePrices: closePrices(reply),
      callIds: reply.calls.map((c) => c.id),
      model: args.model,
    });
  },
});

// Remembers what a helper agent really answered, so that the server can write
// that tool result into the buyer's history itself.
export const recordAdvice = internalMutation({
  args: { gameId: v.string(), buyer, request: v.string(), text: v.string() },
  handler: async (ctx, args) => {
    const gameId = ctx.db.normalizeId("games", args.gameId);
    if (!gameId) return;
    const hash = await sha256(args.request);
    await ctx.db.insert("advice", { gameId, buyer: args.buyer, hash, text: args.text });
  },
});
