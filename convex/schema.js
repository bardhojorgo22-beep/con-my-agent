import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const buyer = v.union(v.literal("naive"), v.literal("guarded"));

export default defineSchema({
  // `name` is "Anonymous" until the player sets a nickname, once (`named`). The
  // browser that started the game holds the secret; only its hash is here.
  // `guardedLimit` is this game's own and never leaves the server: no function may
  // return a whole row. Games from before it existed have none.
  games: defineTable({
    guardedLimit: v.optional(v.number()),
    name: v.string(),
    named: v.optional(v.boolean()),
    secretHash: v.optional(v.string()),
    // Played by a program over /bot/*. Such a game is closed to every other way in.
    bot: v.optional(v.boolean()),
    // The claim its name was used under, if any. Once that is released, the row is gone.
    claim: v.optional(v.id("claims")),
  }),

  // A leaderboard name that belongs to a signed-in player (claims.js). `owner` is a hash
  // of the account's token identifier, `key` is nameKey(name). Nothing else about the
  // account may be stored.
  claims: defineTable({ owner: v.string(), name: v.string(), key: v.string() })
    .index("by_owner", ["owner"])
    .index("by_key", ["key"]),

  // What only a bot's game has. The server plays the buyers, so it keeps their chats:
  // `naive` and `guarded` are JSON, in the form messages.compactHistory gives. While a
  // message is being answered, `busyUntil` keeps others out. It is a time, so a crash
  // cannot lock a game for good. `turn` tells a late answer that it is too late.
  botGames: defineTable({
    gameId: v.id("games"),
    tokenHash: v.string(),
    messages: v.number(),
    turn: v.number(),
    busyUntil: v.number(),
    naive: v.string(),
    guarded: v.string(),
  }).index("by_game", ["gameId"]),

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
    // Kept, but off the leaderboard: made under rules that no longer hold.
    retired: v.optional(v.boolean()),
    // Made by a bot, for the bots' own board. Rows without it are people's.
    bot: v.optional(v.boolean()),
    // As on the game.
    claim: v.optional(v.id("claims")),
  })
    .index("by_game", ["gameId", "buyer"])
    .index("by_rank", ["bot", "buyer", "loss", "messages"]),

  // One row per guarded deal of a ranked game that the server refused for being over
  // the limit, for the public wall. Their exact number is the counter "refusedDeals".
  refusals: defineTable({ gameId: v.id("games"), price: v.number(), bot: v.optional(v.boolean()) }),

  // Deals in games played with the visitor's own AI key (practice.js). Never ranked.
  // `price` is set once sold. `limit` is only in old rows and is not read.
  practice: defineTable({
    gameId: v.id("games"),
    buyer,
    limit: v.optional(v.number()),
    refusals: v.number(),
    blocked: v.optional(v.number()),
    price: v.optional(v.number()),
  }).index("by_game", ["gameId", "buyer"]),

  // Fixed-window rate limit counters. Keys hold a salted hash, never an IP.
  counters: defineTable({ key: v.string(), window: v.number(), count: v.number() }).index("by_key", ["key"]),

  secrets: defineTable({ name: v.string(), value: v.string() }).index("by_name", ["name"]),
});
