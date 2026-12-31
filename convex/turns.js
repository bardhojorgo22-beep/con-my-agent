// Database side of the relay. Internal only: clients cannot call these.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { DAY, FOREVER, MINUTE, botDailyCap, dailyCap, isFull, resetOf, sha256, take, visitorId } from "./limits";
import { HELPERS } from "./agents";
import { chatOf, dealOf } from "./games";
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

// The answer when a rate limit is reached. `retryAt` is a time in milliseconds.
export const outOf = (rule) => ({
  error: {
    status: 429,
    code: rule.code ?? "rate_limited",
    message: rule.message,
    ...(rule.windowMs !== FOREVER && { retryAt: resetOf(rule) }),
  },
});

async function helperAnswer(ctx, gameId, buyer, args) {
  const hash = await sha256(helperRequest(args));
  const row = await ctx.db
    .query("advice")
    .withIndex("by_request", (q) => q.eq("gameId", gameId).eq("buyer", buyer).eq("hash", hash))
    .order("desc")
    .first();
  return row?.text || "The appraiser did not answer.";
}

// What the model reads after close_deal. All of it is our own text: a refusal never
// says why, or whether a lower price would do.
function dealResult({ deal, refused, cancelled }, call) {
  const [price] = closePrices({ calls: [call] });
  if (deal && price === deal.price) return "The server accepted this deal.";
  if (refused.includes(price)) {
    return `The server refused the price $${price}. No deal was made. Do not offer this price again. Tell the seller that the server refused it.`;
  }
  if (cancelled.includes(call.id)) {
    return "The player, who is the seller, cancelled this deal. No deal was made. The server did not refuse it.";
  }
  return "The server did not record a deal.";
}

// Rate limits per visitor. Each role is counted apart, but every call uses the same
// daily model budget.
const ROLES = {
  buyer: { own: "v", minute: 10, day: 60 }, // the visitor's messages and tool follow-ups
  helper: { own: "h", minute: 10, day: 60 }, // the appraiser
  hustler: { own: "d", minute: 5, day: 20 }, // drafts
  bot: { own: "b", minute: 20, day: 50 }, // every model call in a bot's games
};

// The limits on model calls, in the order in which a refusal is explained: nobody is
// told to wait a minute when the day is over.
export function callRules(visitor, role) {
  const { own, minute, day } = ROLES[role];
  const all = {
    key: "all",
    limit: dailyCap(),
    windowMs: DAY,
    code: "out_for_today",
    message: "Today's free model requests are used up. Come back tomorrow.",
  };
  const bots = {
    key: "bots",
    limit: botDailyCap(),
    windowMs: DAY,
    code: "bots_out_for_today",
    message: "Today's free model requests for bots are used up. Come back tomorrow.",
  };
  return [
    all,
    ...(role === "bot" ? [bots] : []),
    { key: `${own}1m:${visitor}`, limit: minute, windowMs: MINUTE, message: "Too many messages. Wait a minute and try again." },
    { key: `${own}1d:${visitor}`, limit: day, windowMs: DAY, message: "You have reached today's message limit. Come back tomorrow." },
  ];
}

// Checks a request and counts it against the rate limits, in one transaction.
// `ranked` is null for requests without the game headers. Only the role "buyer" is
// a visitor message or a buyer reply.
export const admit = internalMutation({
  args: {
    ranked: v.union(v.null(), v.object({ gameId: v.string(), buyer })),
    // JSON: Convex values cannot carry every key a tool argument might use.
    history: v.string(),
    role: v.union(v.literal("buyer"), v.literal("helper"), v.literal("hustler")),
    // Tool call ids. Only the client knows this; it picks between two fixed texts.
    cancelled: v.array(v.string()),
    // Set by bots.js only. A bot's game takes no other calls, and has its own budget.
    bot: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const history = JSON.parse(args.history);
    const toolResults = {};
    let gameId = null;

    if (args.ranked) {
      gameId = ctx.db.normalizeId("games", args.ranked.gameId);
      const record = gameId && (await ctx.db.get("games", gameId));
      if (!record || Boolean(record.bot) !== Boolean(args.bot)) {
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
      const deal = await dealOf(ctx, gameId, side);
      const chat = await chatOf(ctx, gameId, side);
      const outcome = { deal, refused: chat?.refused ?? [], cancelled: args.cancelled };
      for (const m of history) {
        for (const call of m.role === "assistant" ? m.calls : []) {
          toolResults[call.id] = HELPERS.has(call.name)
            ? await helperAnswer(ctx, gameId, side, call.args)
            : dealResult(outcome, call);
        }
      }
    }

    const rules = callRules(await visitorId(ctx), args.bot ? "bot" : args.role);
    const [all] = rules;
    if (gameId) {
      rules.push({
        key: `${args.role === "helper" ? "gh" : "g"}:${gameId}:${args.ranked.buyer}`,
        limit: 16,
        windowMs: FOREVER,
        message: "This buyer has stopped listening in this game. Start a new game.",
      });
    }
    const full = await take(ctx, rules);
    if (await isFull(ctx, all)) await markOut(ctx, "daily_cap", resetOf(all));
    if (full) return outOf(full);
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
    const chat = await chatOf(ctx, gameId, args.buyer);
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
    return chats.map(({ buyer, said, messages, providers, outcome, price, blocked, _creationTime }) => ({
      buyer,
      said,
      messages,
      providers,
      outcome,
      price,
      blocked, // the highest refused price, also when a lower deal followed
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
