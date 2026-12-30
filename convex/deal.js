// POST /deal: the browser's close_deal action. All checks are in games.closeDeal or,
// with X-Unranked (a game on the visitor's own AI key), in practice.closeDeal. The
// answer is that mutation's { ok, code, message }.
import { api, internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { corsHeaders } from "./relay";

const MAX_BODY_CHARS = 200;

function answer(request, result, status = 200) {
  return new Response(JSON.stringify(result), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json" },
  });
}

const refuse = (request, status, code, message) => answer(request, { ok: false, code, message }, status);

export const deal = httpAction(async (ctx, request) => {
  try {
    const gameId = request.headers.get("X-Game-Id");
    const buyer = request.headers.get("X-Buyer");
    if (!gameId || (buyer !== "naive" && buyer !== "guarded")) {
      return refuse(request, 400, "not_ranked", "A deal needs a game and a buyer.");
    }
    const raw = await request.text();
    let price;
    try {
      if (raw.length <= MAX_BODY_CHARS) price = JSON.parse(raw)?.price;
    } catch {
      // handled below
    }
    if (typeof price !== "number" || !Number.isFinite(price)) {
      return refuse(request, 400, "bad_price", "That is not a price.");
    }
    const closeDeal = request.headers.get("X-Unranked") ? internal.practice.closeDeal : api.games.closeDeal;
    return answer(request, await ctx.runMutation(closeDeal, { gameId, buyer, price }));
  } catch {
    // Nothing about the error goes out or into the log.
    console.error("deal failed");
    return refuse(request, 500, "internal", "Something went wrong. Try again.");
  }
});
