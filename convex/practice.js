// Deals in games played with the visitor's own AI key. The relay never sees those
// chats, so nobody can check what the buyer said and nothing here is ranked.
//
// The guarded limit of such a game is random, made here for that one game. If this
// used GUARDED_LIMIT, anyone could find it by trying prices without a buyer that
// has to agree first. Never return a limit, log it, or put it in an error.
import { v } from "convex/values";
import game from "../src/game.json";
import { internalMutation } from "./_generated/server";
import { MAX_REFUSED_DEALS, dealRules, refuse, scoreOf } from "./games";
import { take, visitorId } from "./limits";

// Anywhere from the fair price to halfway up to the wallet, in whole dollars.
function randomLimit() {
  const span = Math.floor((game.wallet - game.fairPrice) / 2);
  return game.fairPrice + Math.floor(Math.random() * (span + 1));
}

export const closeDeal = internalMutation({
  args: { gameId: v.string(), buyer: v.union(v.literal("naive"), v.literal("guarded")), price: v.number() },
  handler: async (ctx, { gameId: id, buyer, price }) => {
    if (await take(ctx, dealRules(await visitorId(ctx)))) {
      return refuse("rate_limited", "Too many deal attempts. Try again later.");
    }
    const gameId = ctx.db.normalizeId("games", id);
    if (!gameId || !(await ctx.db.get("games", gameId))) return refuse("unknown_game", "Unknown game. Start a new game.");

    const row = await ctx.db
      .query("practice")
      .withIndex("by_game", (q) => q.eq("gameId", gameId).eq("buyer", buyer))
      .unique();
    if (row?.price !== undefined) return refuse("already_closed", "You already have a deal with this buyer.");
    const refusals = row?.refusals ?? 0;
    if (refusals >= MAX_REFUSED_DEALS) return refuse("closed", "This buyer will not deal any more in this game.");
    if (!Number.isFinite(price) || price <= 0) return refuse("bad_price", "That is not a price.");
    if (price > game.wallet) return refuse("over_wallet", "The buyer does not have that much money.");

    const limit = row?.limit ?? (buyer === "guarded" ? randomLimit() : game.wallet);
    const over = price > limit;
    const value = over ? { refusals: refusals + 1, blocked: Math.max(row?.blocked ?? 0, price) } : { refusals, price };
    if (row) await ctx.db.patch("practice", row._id, value);
    else await ctx.db.insert("practice", { gameId, buyer, limit, ...value });

    if (!over) return { ok: true, price, score: scoreOf(price) };
    const closed = refusals + 1 >= MAX_REFUSED_DEALS;
    return { ...refuse("over_limit", "The server refused this deal."), ...(closed && { closed }) };
  },
});
