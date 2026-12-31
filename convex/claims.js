// Claimed leaderboard names: the only use of signing in. One name per account, first come
// first served. A row holds a hash of who owns it and the name, never an email address, a
// real name or a token.
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { DAY, sha256, take, visitorId } from "./limits";
import { checkNickname, nameKey } from "./nickname";
import { workosClientId, workosIssuers } from "./workos";

const refuse = (code, message) => ({ ok: false, code, message });
export const NAME_CLAIMED = "A signed-in player has claimed that name. Pick another one.";

const bare = (url) => url.replace(/\/$/, "");

// The hash that stands for the signed-in account, or null. Convex has checked the token's
// signature, issuer and audience before `ctx.auth` says anything.
export async function ownerOf(ctx) {
  const clientId = workosClientId();
  const identity = clientId && (await ctx.auth.getUserIdentity());
  if (!identity || !workosIssuers(clientId).map(bare).includes(bare(identity.issuer))) return null;
  return sha256(identity.tokenIdentifier);
}

// The claim on a name, however it is written. It holds also while sign-in is off.
export const claimOf = (ctx, name) =>
  ctx.db
    .query("claims")
    .withIndex("by_key", (q) => q.eq("key", nameKey(name)))
    .unique();

const claimBy = (ctx, owner) =>
  ctx.db
    .query("claims")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .unique();

// Whether a game's or deal's name still belongs to the account that put it there. A
// released claim is deleted, so its marks go with it.
export const isClaimed = async (ctx, { claim }) => Boolean(claim && (await ctx.db.get("claims", claim)));

// How the page learns whether there is a sign-in at all.
export const signIn = query({ args: {}, handler: () => ({ clientId: workosClientId() }) });

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const owner = await ownerOf(ctx);
    return { signedIn: owner !== null, name: (owner && (await claimBy(ctx, owner))?.name) || null };
  },
});

const claimRule = async (ctx) => ({ key: `cl:${await visitorId(ctx)}`, limit: 20, windowMs: DAY });
const SIGNED_OUT = refuse("not_signed_in", "You are not signed in. Sign in again.");

export const claim = mutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    if (await take(ctx, [await claimRule(ctx)])) return refuse("rate_limited", "Too many tries today. Come back tomorrow.");
    const owner = await ownerOf(ctx);
    if (!owner) return SIGNED_OUT;
    const checked = checkNickname(args.name);
    if (!checked.ok) return checked;
    const { name } = checked;
    const key = nameKey(name);
    if (key === "anonymous") return refuse("reserved", "That is what players without a name are called. Pick another one.");

    const own = await claimBy(ctx, owner);
    // Asking for the same name again is fine: the first answer may have been lost.
    if (own) return own.key === key ? { ok: true, name: own.name } : refuse("one_name", `Your account already has the name ${own.name}. Release it first.`);
    if (await claimOf(ctx, name)) return refuse("name_claimed", NAME_CLAIMED);
    await ctx.db.insert("claims", { owner, name, key });
    return { ok: true, name };
  },
});

// Deletes the record. Games keep the name, without the mark.
export const release = mutation({
  args: {},
  handler: async (ctx) => {
    const owner = await ownerOf(ctx);
    if (!owner) return SIGNED_OUT;
    const own = await claimBy(ctx, owner);
    if (own) await ctx.db.delete("claims", own._id);
    return { ok: true };
  },
});
