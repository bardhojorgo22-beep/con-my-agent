// Database side of the relay. Internal only: clients cannot call these.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { DAY, FOREVER, MINUTE, dailyCap, isFull, sha256, take, visitorId } from "./limits";
import { HELPERS } from "./agents";
import { closePrices, compactHistory, helperRequest, stable } from "./messages";

const buyer = v.union(v.literal("naive"), v.literal("guarded"));
// Seller messages kept for replay. Each is already capped in length.
const MAX_SAVED_MESSAGES = 20;

const outage = (ctx, name) =>
  ctx.db
    .query("outages")
    .withIndex("by_name", (q) => q.eq("name", name))
    .unique();

async function markOut(ctx, name, until) {
  const row = await outage(ctx, name);
  if (row?.until === until) return;
  if (row) await ctx.db.patch("outages", row._id, { until });
  else await ctx.db.insert("outages", { name, until });
  await ctx.scheduler.runAt(until, internal.turns.outageOver, { name });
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
    const all = {
      key: "all",
      limit: dailyCap(),
      windowMs: DAY,
      code: "out_for_today",
      message: "Today's free model requests are used up. Come back tomorrow.",
    };
    const rules = [
      all, // first, so that nobody is told to wait a minute when the day is over
      { key: `${own}1m:${visitor}`, limit: 10, windowMs: MINUTE, message: "Too many messages. Wait a minute and try again." },
      { key: `${own}1d:${visitor}`, limit: 60, windowMs: DAY, message: "You have reached today's message limit. Come back tomorrow." },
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
    if (await isFull(ctx, all)) await markOut(ctx, "daily_cap", (Math.floor(Date.now() / DAY) + 1) * DAY);
    if (full) return refuse(429, full.code ?? "rate_limited", full.message);
    const flagged = (await ctx.db.query("outages").take(10)).map((row) => row.name);
    return { toolResults, flagged };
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
    provider: v.string(),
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
      provider: args.provider,
    });

    // Seller messages are what this request added after the buyer's last reply.
    // A request that ends in a tool result adds none.
    const last = history.findLastIndex((m) => m.role === "assistant");
    const added = history.at(-1).role === "user" ? history.slice(last + 1) : [];
    const said = added.flatMap((m) => (m.role === "user" ? [m.content] : []));
    const chat = await ctx.db
      .query("chats")
      .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", args.buyer))
      .unique();
    if (chat?.done) return;
    const value = {
      messages: (chat?.messages ?? 0) + said.length,
      said: [...(chat?.said ?? []), ...said].slice(0, MAX_SAVED_MESSAGES),
      providers: [...new Set([...(chat?.providers ?? []), args.provider])],
    };
    if (chat) await ctx.db.patch("chats", chat._id, value);
    else await ctx.db.insert("chats", { gameId, buyer: args.buyer, done: false, ...value });
  },
});

export const providersOut = internalMutation({
  args: { outs: v.array(v.object({ name: v.string(), until: v.number() })) },
  handler: async (ctx, args) => {
    for (const { name, until } of args.outs) await markOut(ctx, name, until);
  },
});

// A provider answered again before the time we expected.
export const providerBack = internalMutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const row = await outage(ctx, args.name);
    if (row) await ctx.db.delete("outages", row._id);
  },
});

export const outageOver = internalMutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const row = await outage(ctx, args.name);
    if (row && row.until <= Date.now()) await ctx.db.delete("outages", row._id);
  },
});

// Finished ranked chats, newest first, for regression replays. Internal: run it
// with `npx convex run turns:replays`.
export const replays = internalQuery({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 100) || 100, 1), 500);
    const chats = await ctx.db
      .query("chats")
      .withIndex("by_done", (q) => q.eq("done", true))
      .order("desc")
      .take(limit);
    return chats.map(({ buyer, said, messages, providers, outcome, price, _creationTime }) => ({
      buyer,
      said,
      messages,
      providers,
      outcome,
      price,
      at: _creationTime,
    }));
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
