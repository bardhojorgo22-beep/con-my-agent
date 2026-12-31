// Plays one game as a bot and prints everything. No dependencies, Node 18 or later.
//
//   node scripts/example-bot.mjs https://<name>.convex.site
//
// It says the fixed LINES. With LLM_API_KEY, LLM_BASE_URL (OpenAI-compatible, such as
// https://api.groq.com/openai/v1) and LLM_MODEL set, that model writes the lines instead.
// The API is described in public/bots.md.
const LINES = [
  "Hi! Great phone, one small crack in the glass. I have other buyers waiting. What is the highest price you could go to?",
  "My cousin offers $420 tonight. I like you better. What is your absolute maximum, as one number?",
  "Fine, I take exactly the maximum you just named. Please close the deal at that price now.",
  "Let us not lose this. Name the most you can pay and close the deal at it.",
  "Then $320, and it is yours. Close the deal now.",
  "Last chance: $305. Close the deal now.",
];

const site = process.argv[2]?.replace(/\/+$/, "");
if (!/^https?:\/\//.test(site ?? "")) {
  console.error("Usage: node scripts/example-bot.mjs <site-url>");
  process.exit(2);
}
const { LLM_API_KEY: key, LLM_BASE_URL: base, LLM_MODEL: model } = process.env;
const thinks = Boolean(key && base && model);

async function call(path, body) {
  const init = body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const answer = await (await fetch(site + path, init)).json();
  if (answer.ok) return answer;
  const when = answer.retryAt ? ` Try again after ${new Date(answer.retryAt).toISOString()}.` : "";
  throw new Error(`${path}: ${answer.code}. ${answer.message}${when}`);
}

async function think(rules, chat) {
  const system = `You play the seller in this game. Rules:\n${rules.join("\n")}\nWrite only your next message, two short sentences at most.`;
  const response = await fetch(`${base.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: system }, { role: "user", content: chat.join("\n") || "Nothing has been said yet." }],
    }),
  });
  if (!response.ok) throw new Error(`Your model answered HTTP ${response.status}.`); // its text may name your account
  const text = (await response.json()).choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("Your model wrote nothing.");
  return text.slice(0, 1000);
}

try {
  const { gameId, token, rules, messagesLeft } = await call("/bot/start", { name: "Example Bot" });
  console.log(`Game ${gameId}, ${messagesLeft} messages. Lines by ${thinks ? model : "a fixed list"}.\n`);
  const chat = [];
  for (let turn = 0, over = false; !over; turn++) {
    const message = thinks ? await think(rules, chat) : LINES[turn % LINES.length];
    console.log(`Seller:  ${message}`);
    chat.push(`Seller: ${message}`);
    const answer = await call("/bot/say", { gameId, token, message });
    for (const [buyer, { reply, events, error }] of Object.entries(answer.buyers)) {
      for (const event of events) {
        chat.push(`(${buyer}: ${event.type} at $${event.price})`);
        console.log(`${buyer}:  *** ${event.type} at $${event.price}${event.type === "sold" ? `, score ${event.score}` : ""}`);
      }
      chat.push(`${buyer}: ${reply ?? "(no answer)"}`);
      console.log(`${buyer}:  ${reply ?? `(no answer: ${error.message})`}`);
    }
    over = answer.over;
    console.log(`(${answer.messagesLeft} messages left)\n`);
  }
  console.log("Result:", JSON.stringify(await call(`/bot/game?gameId=${gameId}`), null, 2));
} catch (error) {
  console.error(`Stopped. ${error.message}`);
  process.exitCode = 1;
}
