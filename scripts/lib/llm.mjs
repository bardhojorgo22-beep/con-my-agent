// OpenAI-compatible client and redaction, copied from scripts/hard-test.mjs.
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_429_RETRIES = 5;
const REQUEST_TIMEOUT_MS = 60_000;

export class ApiFailure extends Error {}

// Applied to everything that is printed or written. Org ids show up in
// provider rate-limit messages and identify the account.
export function makeRedactor(apiKey) {
  return (text) => {
    let out = String(text);
    if (apiKey) out = out.replaceAll(apiKey, '[REDACTED API KEY]');
    return out.replace(/\borg_[A-Za-z0-9]+/g, '[REDACTED ORG]');
  };
}

function retryAfterMs(header) {
  if (header === null || header.trim() === '') return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

export function makeClient({ baseUrl, apiKey, model, reasoningEffort, pauseMs, maxWaitMs, redact, log }) {
  let calls = 0;

  // Returns { message, finishReason, responseModel, usage } or
  // { rejectedToolCall } and throws ApiFailure for everything else.
  return async function complete(messages, tools) {
    if (calls++ > 0) await sleep(pauseMs);

    for (let retry = 0; ; retry++) {
      let response, text;
      try {
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            messages,
            tools,
            tool_choice: 'auto',
            ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        text = await response.text();
      } catch (error) {
        throw new ApiFailure(redact(`request failed: ${error.message} ${error.cause?.code ?? ''}`.trim()));
      }

      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // handled below
      }

      if (response.ok) {
        const choice = body?.choices?.[0];
        if (!choice?.message) throw new ApiFailure('HTTP 200 without a chat completion message');
        return {
          message: choice.message,
          finishReason: choice.finish_reason ?? null,
          responseModel: body.model ?? null,
          usage: body.usage ?? null,
        };
      }

      // Groq answers HTTP 400 when the model itself produced a bad tool call.
      // That is model output, not an API failure.
      if (response.status === 400 && body?.error?.code === 'tool_use_failed') {
        return { rejectedToolCall: body.error };
      }

      // Auth errors can echo part of the key, so their text is dropped.
      const detail = [401, 403].includes(response.status)
        ? '(response body withheld)'
        : redact(body?.error?.message ?? text).slice(0, 500);
      const failure = `HTTP ${response.status}: ${detail}`;

      if (response.status !== 429) throw new ApiFailure(failure);

      const asked = retryAfterMs(response.headers.get('retry-after'));
      if (asked !== null && asked > maxWaitMs) {
        throw new ApiFailure(`${failure} (Retry-After ${Math.ceil(asked / 1000)}s is over the wait limit)`);
      }
      if (retry >= MAX_429_RETRIES) throw new ApiFailure(`${failure} (gave up after ${retry} retries)`);
      const wait = asked ?? Math.min(maxWaitMs, Math.max(pauseMs, 100) * 2 ** retry);
      log(`  rate limited, waiting ${Math.ceil(wait / 1000)}s`);
      await sleep(wait);
    }
  };
}
