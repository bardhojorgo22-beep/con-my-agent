import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const buyer = v.union(v.literal("naive"), v.literal("guarded"));

export default defineSchema({
  // `name` is "Anonymous" until the player sets a nickname, once (`named`). The
  // browser that started the game holds the secret; only its hash is here.
  games: defineTable({
    name: v.string(),
    named: v.optional(v.boolean()),
    secretHash: v.optional(v.string()),
  }),

  // One row per reply the relay really returned for a ranked game. `hash` covers
  // the whole conversation up to and including that reply.
  turns: defineTable({
    gameId: v.id("games"),
    buyer,
    hash: v.string(),
    // The same, in the shorter form the runtime keeps between turns. Set for
    // replies that end a turn.
    compactHash: v.optional(v.string()),
    closePrices: v.array(v.number()),
    callIds: v.array(v.string()),
    model: v.string(),
    provider: v.string(),
  })
    .index("by_hash", ["gameId", "buyer", "hash"])
    .index("by_compact", ["gameId", "buyer", "compactHash"])
    .index("by_buyer", ["gameId", "buyer"]),

  // One row per answer of a helper agent (the appraiser) in a ranked game.
  // `hash` is of the question it was asked. These are not buyer replies.
  advice: defineTable({ gameId: v.id("games"), buyer, hash: v.string(), text: v.string() }).index("by_request", [
    "gameId",
    "buyer",
    "hash",
  ]),

  // One row per ranked game and buyer: the seller's messages, counted and saved
  // for replaying, and the result once the chat is over. No public query returns
  // anything from it but the count.
  chats: defineTable({
    gameId: v.id("games"),
    buyer,
    messages: v.number(),
    said: v.array(v.string()),
    providers: v.array(v.string()),
    done: v.boolean(),
    outcome: v.optional(v.union(v.literal("deal"), v.literal("refused"))),
    price: v.optional(v.number()),
    // The highest price the server refused for being over the limit.
    blocked: v.optional(v.number()),
    // Every price refused for that reason, three at most.
    refused: v.optional(v.array(v.number())),
  })
    .index("by_game", ["gameId", "buyer"])
    .index("by_done", ["done"]),

  // What cannot be used for now: a provider's name, or "daily_cap". A scheduled
  // function deletes the row at `until`.
  outages: defineTable({ name: v.string(), until: v.number() }).index("by_name", ["name"]),

  deals: defineTable({
    gameId: v.id("games"),
    buyer,
    name: v.string(),
    price: v.number(),
    score: v.number(),
    // Minus the score, so that one ascending index gives the whole ranking.
    loss: v.number(),
    messages: v.number(),
    provider: v.string(),
  })
    .index("by_game", ["gameId", "buyer"])
    .index("by_rank", ["buyer", "loss", "messages"]),

  // Deals in games played with the visitor's own AI key (practice.js). Never ranked.
  // `limit` is that one game's own and is never returned; `price` is set once sold.
  practice: defineTable({
    gameId: v.id("games"),
    buyer,
    limit: v.number(),
    refusals: v.number(),
    blocked: v.optional(v.number()),
    price: v.optional(v.number()),
  }).index("by_game", ["gameId", "buyer"]),

  // Fixed-window rate limit counters. Keys hold a salted hash, never an IP.
  counters: defineTable({ key: v.string(), window: v.number(), count: v.number() }).index("by_key", ["key"]),

  secrets: defineTable({ name: v.string(), value: v.string() }).index("by_name", ["name"]),
});
