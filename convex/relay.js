// POST /llm/v1/chat/completions: a checked, capped relay to the providers.
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { HELPERS, isHustler } from "./agents";
import { BadRequest, MAX_BODY_BYTES, canonicalReply, checkRequest, providerMessages } from "./messages";
import { MINUTE } from "./limits";
import { outUntil, providers } from "./providers";

const MAX_OUTPUT_TOKENS = 600;
const PROVIDER_TIMEOUT_MS = 30_000;

export function corsHeaders(request) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      request.headers.get("Access-Control-Request-Headers") ?? "Content-Type, Authorization, X-Game-Id, X-Buyer",
    "Access-Control-Max-Age": "86400",
  };
}

// Errors use the OpenAI shape and only ever carry our own text.
function failure(request, status, code, message) {
  return new Response(JSON.stringify({ error: { message, type: "relay_error", code } }), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json" },
  });
}

export const preflight = httpAction(async (_ctx, request) => new Response(null, { status: 204, headers: corsHeaders(request) }));

// Returns { response, provider } from the first provider that answers, else
// { status }. `outs` lists the providers found to be used up for the day.
async function callProviders(payload) {
  let status = 0;
  const outs = [];
  const list = providers();
  for (const provider of list) {
    // Guarded in case the runtime has no AbortController.
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), PROVIDER_TIMEOUT_MS);
    try {
      const response = await fetch(`${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${provider.key}` },
        body: JSON.stringify({ ...payload, [provider.capField]: MAX_OUTPUT_TOKENS, model: provider.model }),
        signal: controller?.signal,
      });
      if (response.ok) return { response, provider, outs };
      status = response.status;
      // Provider error bodies name accounts: they are searched, never passed on.
      console.warn(`provider ${provider.name}: HTTP ${status}`);
      const until = outUntil(provider, status, response.headers.get("retry-after"), await response.text());
      if (until) outs.push({ name: provider.name, until });
      // 401 and 403: a revoked key must not stop the game. Any other 4xx is about the
      // request itself, which the next provider would refuse too.
      else if (![401, 403, 429].includes(status) && status < 500) break;
    } catch {
      status = 503;
      console.warn(`provider ${provider.name}: request failed`);
    } finally {
      clearTimeout(timer);
    }
  }
  return { status, outs, allOut: outs.length === list.length };
}

// Copies server-sent events to `write`, collecting the reply on the way. From
// the chunk that ends the reply onwards, events are held until `save` is done,
// so a client can never act on a reply the server has not recorded.
async function relayStream(body, write, save) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let held = "";
  let finished = false;
  let content = "";
  const calls = [];

  const handle = async (line) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    const event = `data: ${data}\n\n`;
    if (data !== "[DONE]") {
      const chunk = JSON.parse(data);
      if (chunk.error) throw new Error("provider stream error");
      const choice = chunk.choices?.[0];
      content += choice?.delta?.content ?? "";
      for (const part of choice?.delta?.tool_calls ?? []) {
        const call = (calls[part.index ?? 0] ??= { id: "", function: { name: "", arguments: "" } });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name = part.function.name;
        call.function.arguments += part.function?.arguments ?? "";
      }
      if (choice?.finish_reason) finished = true;
    }
    if (finished) held += event;
    else await write(event);
  };

  for (;;) {
    const { value, done } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = done ? "" : lines.pop();
    for (const line of lines) await handle(line.replace(/\r$/, ""));
    if (done) break;
  }
  // A cut-off reply is not recorded.
  if (!finished) throw new Error("provider stream ended early");
  await save(content, calls.filter(Boolean));
  await write(held);
}

function unrankedResults(history, clientResults) {
  const results = {};
  for (const call of history.flatMap((m) => (m.role === "assistant" ? m.calls : []))) {
    if (HELPERS.has(call.name)) results[call.id] = clientResults[call.id];
  }
  return results;
}

export const NO_ANSWER = { status: 502, code: "provider_error", message: "The model could not answer. Try sending that again." };

// Checks one chat request, counts it and sends it to a provider. Returns { error } or
// { response, history, stream, save }. A reply counts only once `save` was given it.
// `ranked` is { gameId, buyer } or null. Throws BadRequest.
async function relay(ctx, { body, side, ranked, bot }) {
  const { agent, history, clientResults, cancelled, stream } = checkRequest(body, side);

  if (providers().length === 0) {
    return { error: { status: 503, code: "not_configured", message: "No model provider is configured." } };
  }

  const historyJson = JSON.stringify(history);
  const admitted = await ctx.runMutation(internal.turns.admit, {
    ranked,
    history: historyJson,
    role: isHustler(agent) ? "hustler" : agent.helper ? "helper" : "buyer",
    cancelled,
    ...(bot && { bot }),
  });
  if (admitted.error) return admitted;

  // Built from scratch: the client chooses neither model nor any parameter.
  const { response, provider, status, outs, allOut } = await callProviders({
    // Unranked requests have nothing recorded, so a helper's answer is taken
    // from the client. Nothing from an unranked request can become a deal.
    messages: providerMessages(agent, history, ranked ? admitted.toolResults : unrankedResults(history, clientResults)),
    // Helpers have no tools.
    ...(agent.tools.length && { tools: agent.tools, tool_choice: "auto" }),
    stream,
  });
  if (outs.length) await ctx.runMutation(internal.turns.providersOut, { outs });
  if (!response) {
    if (allOut) {
      const retryAt = Math.min(...outs.map((out) => out.until));
      return { error: { status: 429, code: "out_for_today", message: "Today's free model requests are used up. Come back tomorrow.", retryAt } };
    }
    return status === 429
      ? { error: { status, code: "providers_busy", message: "The models are busy. Wait a minute and try again.", retryAt: Date.now() + MINUTE } }
      : { error: NO_ANSWER };
  }

  if (admitted.flagged.includes(provider.name)) {
    await ctx.runMutation(internal.turns.providerBack, { name: provider.name });
  }

  const save = async (content, toolCalls) => {
    if (!ranked) return;
    if (agent.helper) {
      const { content: text } = canonicalReply(content, []);
      await ctx.runMutation(internal.turns.recordAdvice, { ...ranked, request: history[0].content, text });
      return;
    }
    await ctx.runMutation(internal.turns.record, {
      ...ranked,
      history: historyJson,
      reply: JSON.stringify(canonicalReply(content, toolCalls)),
      model: provider.model,
      provider: provider.name,
    });
  };
  return { response, history, stream, save };
}

// Reads and records a reply that is not streamed.
async function wholeReply({ response, save }) {
  const reply = await response.json();
  const message = reply.choices?.[0]?.message;
  if (!message) return { error: NO_ANSWER };
  await save(message.content, message.tool_calls);
  return { reply, message };
}

// One model call in a bot's game, for bots.js. Returns { error } or { history, reply },
// both in canonical form. Never throws.
export async function askForBot(ctx, { gameId, buyer, agent, messages }) {
  try {
    const body = { messages: [{ role: "system", content: agent.instructions }, ...messages], tools: agent.tools };
    const sent = await relay(ctx, { body, side: buyer, ranked: { gameId, buyer }, bot: true });
    if (sent.error) return sent;
    const { error, message } = await wholeReply(sent);
    return error ? { error } : { history: sent.history, reply: canonicalReply(message.content, message.tool_calls) };
  } catch (error) {
    if (error instanceof BadRequest) return { error: { status: 400, code: "bad_request", message: error.message } };
    console.error("bot relay failed");
    return { error: NO_ANSWER };
  }
}

export const completions = httpAction(async (ctx, request) => {
  try {
    const gameId = request.headers.get("X-Game-Id");
    const side = request.headers.get("X-Buyer");
    if (side !== null && side !== "naive" && side !== "guarded") {
      return failure(request, 400, "bad_request", "X-Buyer must be naive or guarded.");
    }
    const ranked = gameId && side ? { gameId, buyer: side } : null;

    if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) {
      return failure(request, 413, "too_large", "Request is too large.");
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
      return failure(request, 413, "too_large", "Request is too large.");
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return failure(request, 400, "bad_request", "The body must be JSON.");
    }
    const sent = await relay(ctx, { body, side, ranked });
    if (sent.error) return failure(request, sent.error.status, sent.error.code, sent.error.message);

    if (sent.stream) {
      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      // A client that hangs up must not stop the reply from being recorded and
      // counted, or it could read the buyer's answers for free.
      const write = (text) => writer.write(encoder.encode(text)).catch(() => {});
      void relayStream(sent.response.body, write, sent.save).then(
        () => writer.close().catch(() => {}),
        (error) => {
          console.warn("stream relay failed");
          return writer.abort(error).catch(() => {});
        },
      );
      return new Response(readable, {
        headers: { ...corsHeaders(request), "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
      });
    }

    const { error, reply } = await wholeReply(sent);
    if (error) return failure(request, error.status, error.code, error.message);
    const { id, object, created, choices, usage } = reply;
    return new Response(JSON.stringify({ id, object, created, model: reply.model, choices: choices.slice(0, 1), usage }), {
      headers: { ...corsHeaders(request), "Content-Type": "application/json" },
    });
  } catch (error) {
    if (error instanceof BadRequest) return failure(request, 400, "bad_request", error.message);
    console.error("relay failed");
    return failure(request, 500, "internal", "Something went wrong. Try again.");
  }
});
