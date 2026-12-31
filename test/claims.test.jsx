// Claimed names on the server, in convex-test: a mock backend, not a Convex deployment.
// `withIdentity` stands for a token that Convex has already checked, so signatures are
// NOT tested here. Nothing contacts WorkOS.
// The .jsx extension keeps `node --test` from picking this vitest file up.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.js");
const CLIENT = "client_01TEST";
const EMAIL = "real.person@example.com";
const issuer = `https://api.workos.com/user_management/${CLIENT}`;
// What a token could carry at worst. None of it may be stored or returned.
const person = (n, more) => ({ subject: `user_${n}`, issuer, name: "Real Person", email: EMAIL, sid: `session_${n}`, ...more });

let t, ann, bob, seen;

beforeEach(() => {
  vi.stubEnv("WORKOS_CLIENT_ID", CLIENT);
  vi.stubEnv("GROQ_API_KEY", "fake-key");
  t = convexTest(schema, modules);
  ann = t.withIdentity(person("ann"));
  bob = t.withIdentity(person("bob"));
  seen = [];
});
afterEach(() => vi.unstubAllEnvs());

const keepAnswer = (answer) => {
  seen.push(JSON.stringify(answer));
  return answer;
};
const claim = async (who, name) => keepAnswer(await who.mutation(api.claims.claim, { name }));
const release = async (who) => keepAnswer(await who.mutation(api.claims.release, {}));
const mine = async (who) => keepAnswer(await who.query(api.claims.mine, {}));
const name = async (who, game, nickname) => keepAnswer(await who.mutation(api.games.setNickname, { ...game, nickname }));
const board = async () => keepAnswer(await t.query(api.games.topScores, { buyer: "naive" })).map((d) => [d.name, d.claimed]);
const rows = (table) => t.run((ctx) => ctx.db.query(table).collect());

let games = 0;
// A game with one deal, or with one refused deal.
async function played({ refused = false } = {}) {
  const secret = (++games).toString(16).padStart(64, "0");
  const { gameId } = await t.mutation(api.games.startGame, { secret });
  const buyer = refused ? "guarded" : "naive";
  const price = refused ? 900 : 340;
  await t.run(async (ctx) => {
    await ctx.db.insert("turns", { gameId, buyer, hash: "x", closePrices: [price], callIds: [], model: "fake", provider: "fake" });
    await ctx.db.insert("chats", { gameId, buyer, messages: 1, said: [], providers: [], done: false });
  });
  const result = await t.mutation(api.games.closeDeal, { gameId, buyer, price });
  expect(result.code).toBe(refused ? "over_limit" : undefined);
  return { gameId, secret };
}
const startBot = async (botName) => {
  const response = await t.fetch("/bot/start", { method: "POST", body: JSON.stringify({ name: botName }) });
  return { status: response.status, json: keepAnswer(await response.json()) };
};

describe("off", () => {
  test("without the variable, or with anything that is not a client id, there is no sign-in", async () => {
    expect((await claim(ann, "Shark")).ok).toBe(true);
    for (const value of [undefined, "", "off", "client_x; script-src *", "https://evil.example"]) {
      vi.stubEnv("WORKOS_CLIENT_ID", value);
      expect(await t.query(api.claims.signIn, {})).toEqual({ clientId: null });
      expect(await mine(ann)).toEqual({ signedIn: false, name: null });
      expect((await claim(ann, "Other")).code).toBe("not_signed_in");
      expect((await release(ann)).code).toBe("not_signed_in");
    }
    // Everybody plays and types nicknames as before, and a claim still holds.
    const game = await played();
    expect((await name(ann, game, "Shark")).code).toBe("name_claimed");
    expect(await name(t, game, "Minnow")).toEqual({ ok: true, name: "Minnow" });
    vi.stubEnv("WORKOS_CLIENT_ID", CLIENT);
    expect(await t.query(api.claims.signIn, {})).toEqual({ clientId: CLIENT });
  });

  test("auth.config has no provider without the variable, even when reading it throws", async () => {
    const load = async () => {
      vi.resetModules();
      return (await import("../convex/auth.config.js")).default.providers;
    };
    const jwks = `https://api.workos.com/sso/jwks/${CLIENT}`;
    expect(await load()).toEqual([
      { type: "customJwt", algorithm: "RS256", jwks, issuer: "https://api.workos.com/", applicationID: CLIENT },
      { type: "customJwt", algorithm: "RS256", jwks, issuer },
    ]);
    vi.stubEnv("WORKOS_CLIENT_ID", undefined);
    expect(await load()).toEqual([]);
    vi.stubEnv("WORKOS_CLIENT_ID", "off");
    expect(await load()).toEqual([]);

    // How we expect a real push to answer that read. This is an imitation.
    const real = process.env;
    process.env = new Proxy(real, {
      get(env, key) {
        if (key === "WORKOS_CLIENT_ID") throw new Error("Environment variable WORKOS_CLIENT_ID is used in auth config file but its value was not set");
        return env[key];
      },
    });
    try {
      expect(await load()).toEqual([]);
    } finally {
      process.env = real;
    }
  });
});

describe("claiming", () => {
  test("first come, first served; capitals and spaces do not make another name", async () => {
    expect(await claim(ann, "  Phone   Shark ")).toEqual({ ok: true, name: "Phone Shark" });
    expect(await mine(ann)).toEqual({ signedIn: true, name: "Phone Shark" });
    expect(await mine(bob)).toEqual({ signedIn: true, name: null });
    for (const same of ["Phone Shark", "phoneshark", "PHONE SHARK", "ｐｈｏｎｅ Shark"]) {
      expect((await claim(bob, same)).code, same).toBe("name_claimed");
      expect((await claim(ann, same)), same).toEqual({ ok: true, name: "Phone Shark" }); // a repeated request
    }
    expect(await rows("claims")).toHaveLength(1);
  });

  test("one name per account, through the same check as nicknames", async () => {
    for (const bad of ["", "evil.com", "a".repeat(21), "n1gg3r"]) expect((await claim(ann, bad)).code).toBe("bad_nickname");
    expect((await claim(ann, "ANONYMOUS")).code).toBe("reserved");
    await claim(ann, "Shark");
    const second = await claim(ann, "Whale");
    expect(second.code).toBe("one_name");
    expect(second.message).toContain("Shark");
    expect((await rows("claims")).map((c) => c.name)).toEqual(["Shark"]);
  });

  test("a missing or foreign identity claims and releases nothing", async () => {
    await claim(ann, "Shark");
    const strangers = [
      t,
      t.withIdentity(person("ann", { issuer: "https://evil.example" })),
      t.withIdentity(person("ann", { issuer: "https://api.workos.com/user_management/client_02OTHER" })),
    ];
    for (const who of strangers) {
      expect(await mine(who)).toEqual({ signedIn: false, name: null });
      expect((await claim(who, "Whale")).code).toBe("not_signed_in");
      expect((await release(who)).code).toBe("not_signed_in");
    }
    // An account is never taken from the arguments.
    const [{ owner }] = await rows("claims");
    await expect(t.mutation(api.claims.release, { owner })).rejects.toThrow();
    await expect(t.mutation(api.claims.claim, { name: "Whale", owner })).rejects.toThrow();
    // The same user under WorkOS's other issuer is a valid sign-in, though another account to us.
    expect((await mine(t.withIdentity(person("ann", { issuer: "https://api.workos.com/" })))).signedIn).toBe(true);
    expect((await rows("claims")).map((c) => c.name)).toEqual(["Shark"]);
  });

  test("tries are limited per visitor", async () => {
    for (let i = 0; i < 20; i++) await claim(ann, "x.y");
    expect((await claim(ann, "Shark")).code).toBe("rate_limited");
  });
});

describe("using a name", () => {
  test("nobody else can use a claimed name, and the owner needs the game's secret", async () => {
    await claim(ann, "Shark");
    const game = await played();
    const other = await played();
    for (const who of [t, bob]) {
      const answer = await name(who, game, "s h a r k");
      expect(answer.code).toBe("name_claimed");
      expect(answer.message).toContain("sign in");
    }
    expect((await name(ann, { ...game, secret: other.secret }, "Shark")).code).toBe("not_yours");
    expect(await board()).toEqual([["Anonymous", undefined], ["Anonymous", undefined]]);
    expect(await name(ann, game, "shark")).toEqual({ ok: true, name: "Shark", claimed: true });
    expect(await name(ann, game, "Shark")).toEqual({ ok: true, name: "Shark", claimed: true }); // repeated
    expect(await name(t, other, "Minnow")).toEqual({ ok: true, name: "Minnow" });
    expect(await board()).toEqual([["Shark", true], ["Minnow", undefined]]);
    // Another free name does not carry the mark, whoever is signed in.
    const third = await played();
    expect(await name(ann, third, "Free")).toEqual({ ok: true, name: "Free" });
  });

  test("a claim starts from now: older games keep the name without the mark", async () => {
    const old = await played();
    const own = await played();
    await name(t, old, "Shark");
    await name(t, own, "shark");
    expect((await claim(ann, "Shark")).ok).toBe(true);
    expect(await board()).toEqual([["Shark", undefined], ["shark", undefined]]);
    // With its secret, the game just played becomes a claimed one. A guess does nothing.
    expect((await name(bob, own, "Shark")).code).toBe("already_named");
    expect((await name(ann, own, "Whale")).code).toBe("already_named");
    expect(await name(ann, own, "Shark")).toEqual({ ok: true, name: "Shark", claimed: true });
    expect(await board()).toEqual([["Shark", undefined], ["Shark", true]]);
  });

  test("later deals and the wall carry the mark", async () => {
    await claim(ann, "Shark");
    const game = await played({ refused: true });
    await name(ann, game, "Shark");
    expect(keepAnswer(await t.query(api.games.refusedDeals, {})).rows).toMatchObject([{ name: "Shark", claimed: true, price: 900 }]);
    await t.run((ctx) =>
      ctx.db.insert("turns", { gameId: game.gameId, buyer: "naive", hash: "y", closePrices: [320], callIds: [], model: "fake", provider: "fake" }),
    );
    await t.mutation(api.games.closeDeal, { gameId: game.gameId, buyer: "naive", price: 320 });
    expect(await board()).toEqual([["Shark", true]]);
  });

  test("a bot cannot use a claimed name, not even its owner's bot", async () => {
    expect((await startBot("Robo")).status).toBe(200);
    await claim(ann, "Robo");
    for (const same of ["Robo", "rob O"]) {
      expect(await startBot(same)).toMatchObject({ status: 400, json: { ok: false, code: "name_claimed" } });
    }
    expect((await startBot("Robo 2")).status).toBe(200);
  });
});

describe("releasing", () => {
  test("deletes the record and the marks; then the name is free, and the next owner gets no old marks", async () => {
    await claim(ann, "Shark");
    const game = await played();
    await name(ann, game, "Shark");
    expect(await release(bob)).toEqual({ ok: true }); // has none, and touches nobody's
    expect(await board()).toEqual([["Shark", true]]);

    expect(await release(ann)).toEqual({ ok: true });
    expect(await rows("claims")).toEqual([]);
    expect(await mine(ann)).toEqual({ signedIn: true, name: null });
    expect(await board()).toEqual([["Shark", undefined]]);
    expect((await startBot("Shark")).status).toBe(200);

    expect((await claim(bob, "shark")).ok).toBe(true);
    expect(await board()).toEqual([["Shark", undefined]]);
    expect((await claim(ann, "Whale")).ok).toBe(true);
  });
});

test("no email, real name, token or account number is stored or returned", async () => {
  await claim(ann, "Shark");
  await name(ann, await played(), "Shark");
  await name(ann, await played({ refused: true }), "Shark");
  await mine(ann);
  await board();
  keepAnswer(await t.query(api.games.refusedDeals, {}));
  expect(Object.keys((await rows("claims"))[0]).sort()).toEqual(["_creationTime", "_id", "key", "name", "owner"]);
  const [{ owner }] = await rows("claims");
  expect(owner).toMatch(/^[0-9a-f]{64}$/);
  // The hash of the account stays on the server, and in no other table.
  expect(seen.join()).not.toContain(owner);
  const elsewhere = await Promise.all(Object.keys(schema.tables).filter((table) => table !== "claims").map(rows));
  expect(JSON.stringify(elsewhere)).not.toContain(owner);
  const everything = seen.join() + JSON.stringify([elsewhere, await rows("claims")]);
  for (const secret of [EMAIL, "Real Person", "user_ann", "session_ann", "eyJ"]) expect(everything).not.toContain(secret);
});
