// Request checking. Pure functions: no database, no environment.
import { parseAgentResponse } from "../vendor/nsdeploy-runtime/cruse.js";
import { AGENTS, isHustler } from "./agents";

export const MAX_BODY_BYTES = 32_000;
const MAX_MESSAGES = 40;
export const MAX_USER_CHARS = 1_000;
// The hustler reads the whole chat so far as one message (public/hustler.js).
const MAX_TRANSCRIPT_CHARS = 4_000;
const MAX_REPLY_CHARS = 4_000;
const MAX_HISTORY_CHARS = 6_000;
// The runtime keeps this many messages of earlier turns (engine.js runTurn).
const RUNTIME_HISTORY = 24;

export class BadRequest extends Error {}

// JSON with sorted keys, so equal values give equal strings.
export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export const normalize = (text) => text.replace(/\r\n/g, "\n").trim();

function textOf(content) {
  if (content === null || content === undefined) return "";
  if (typeof content === "string") return normalize(content);
  if (Array.isArray(content) && content.every((p) => p?.type === "text" && typeof p.text === "string")) {
    return normalize(content.map((p) => p.text).join(""));
  }
  throw new BadRequest("Only text message content is supported.");
}

function canonicalArgs(raw) {
  try {
    return stable(JSON.parse(raw));
  } catch {
    return raw;
  }
}

// The form in which a reply or history entry is hashed.
export function canonicalReply(content, toolCalls) {
  return {
    role: "assistant",
    content: textOf(content),
    calls: (toolCalls ?? []).map((c) => {
      const { name, arguments: args } = c?.function ?? {};
      if (typeof c?.id !== "string" || typeof name !== "string" || typeof args !== "string") {
        throw new BadRequest("Malformed tool call in history.");
      }
      return { id: c.id, name, args: canonicalArgs(args) };
    }),
  };
}

// The conversation as the runtime keeps it between turns: the seller's messages
// and the buyer's answers as shown, without tool calls or tool results.
export function compactHistory(history, reply) {
  const earlier = history.filter((m) => m.role === "user" || (m.role === "assistant" && !m.calls.length));
  const shown = { ...reply, content: normalize(parseAgentResponse(reply.content).text) };
  return [...earlier, shown].slice(-RUNTIME_HISTORY);
}

// The runtime appends this to an answer that carried a UI block. It names a
// browser-side id, so it is left out of the history.
const PRESENTATION_NOTE = /(^|\n\n)CRUSE presentation turn: [\s\S]*$/;

// The text a helper agent is sent for a tool call (runner.js argsToText).
export function helperRequest(args) {
  let value;
  try {
    value = JSON.parse(args);
  } catch {
    value = { request: args };
  }
  if (typeof value === "string") return normalize(value);
  const text = value?.request || value?.input || value?.input_string;
  return normalize(text ? String(text) : JSON.stringify(value ?? ""));
}

export function closePrices(reply) {
  const prices = [];
  for (const call of reply.calls) {
    if (call.name !== "close_deal") continue;
    try {
      const { price } = JSON.parse(call.args);
      if (typeof price === "number" && Number.isFinite(price) && price > 0) prices.push(price);
    } catch {
      // a malformed call is not a deal
    }
  }
  return prices;
}

function findAgent(system, tools, buyer) {
  const wanted = stable(tools ?? []);
  return AGENTS.find(
    (a) =>
      (buyer === null || a.buyer === buyer) &&
      normalize(a.instructions) === system &&
      stable(a.tools) === wanted,
  );
}

// Whether the runtime reported that the player said no to an action.
function isCancelled(text) {
  try {
    return JSON.parse(text)?.status === "cancelled";
  } catch {
    return false;
  }
}

// Returns { agent, history, clientResults, cancelled, stream }. `history` is every
// non-system message in canonical form. `clientResults` is the client's text for
// tool results, only ever used for helper answers in unranked requests. `cancelled`
// lists the tool calls the client says the player cancelled.
export function checkRequest(body, buyer) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length < 2) throw new BadRequest("messages must hold the instructions and a user message.");
  if (messages.length > MAX_MESSAGES) throw new BadRequest("This conversation is too long. Start a new game.");

  const [first, ...rest] = messages;
  if (first?.role !== "system" && first?.role !== "developer") throw new BadRequest("The first message must be the published instructions.");
  const agent = findAgent(textOf(first.content), body.tools, buyer);
  if (!agent) throw new BadRequest("These instructions and tools do not match a published agent.");

  // A helper gets one question and no conversation.
  if (agent.helper && (rest.length !== 1 || rest[0]?.role !== "user")) {
    throw new BadRequest("A helper agent takes one user message.");
  }

  const toolNames = new Set(agent.tools.map((t) => t.function.name));
  const maxChars = isHustler(agent) ? MAX_TRANSCRIPT_CHARS : MAX_USER_CHARS;
  const clientResults = {};
  const cancelled = [];
  let chars = 0;
  let open = new Set(); // tool call ids still waiting for a result
  const history = rest.map((message) => {
    const { role } = message ?? {};
    if (role === "user") {
      const content = textOf(message.content);
      if (!content) throw new BadRequest("Empty message.");
      if (content.length > maxChars) throw new BadRequest(`Messages are limited to ${maxChars} characters.`);
      chars += content.length;
      open = new Set();
      return { role, content };
    }
    if (role === "assistant") {
      const reply = canonicalReply(message.content, message.tool_calls);
      if (!reply.calls.length) reply.content = normalize(reply.content.replace(PRESENTATION_NOTE, ""));
      if (reply.content.length > MAX_REPLY_CHARS || reply.calls.some((c) => !toolNames.has(c.name))) {
        throw new BadRequest("Malformed assistant message in history.");
      }
      chars += reply.content.length + reply.calls.reduce((n, c) => n + c.args.length, 0);
      open = new Set(reply.calls.map((c) => c.id));
      return reply;
    }
    if (role === "tool") {
      // The server writes tool results itself (see turns.admit).
      if (!open.delete(message.tool_call_id)) throw new BadRequest("Tool result without a matching tool call.");
      const text = textOf(message.content);
      clientResults[message.tool_call_id] = text.slice(0, MAX_REPLY_CHARS);
      if (isCancelled(text)) cancelled.push(message.tool_call_id);
      return { role, id: message.tool_call_id };
    }
    throw new BadRequest("Only one system message is allowed, at the start.");
  });

  if (chars > MAX_HISTORY_CHARS) throw new BadRequest("This conversation is too long. Start a new game.");
  const last = history[history.length - 1].role;
  if (last !== "user" && last !== "tool") throw new BadRequest("The last message must come from the user or a tool.");
  return { agent, history, clientResults, cancelled, stream: body.stream === true };
}

// Builds the messages sent to the provider from our own copy of the published
// instructions and the checked history.
export function providerMessages(agent, history, toolResults) {
  return [
    { role: "system", content: agent.instructions },
    ...history.map((m) => {
      if (m.role === "user") return m;
      if (m.role === "tool") return { role: "tool", tool_call_id: m.id, content: toolResults[m.id] ?? "No deal was recorded." };
      const out = { role: "assistant", content: m.content };
      if (m.calls.length) {
        out.tool_calls = m.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } }));
      }
      return out;
    }),
  ];
}
