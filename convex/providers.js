// The one ranked model, gpt-oss-120b, on the providers that serve it, in order.
// The relay moves on after a 429, a 5xx or a network error. No other model is
// ever used: the game was only proven on this one.
//
// Keys are read from Convex environment variables only; a provider whose
// variables are unset is skipped. Cloudflare has NOT been called for real.
//
// reasoning_effort is left unset, as in the test run the game passed.
import { DAY, HOUR, MINUTE } from "./limits";

const env = (name) => (process.env[name] ?? "").trim();

export function providers() {
  const list = [];
  const groqKey = env("GROQ_API_KEY");
  if (groqKey) {
    list.push({
      name: "groq",
      baseUrl: "https://api.groq.com/openai/v1",
      key: groqKey,
      model: "openai/gpt-oss-120b",
      capField: "max_completion_tokens",
    });
  }
  const account = env("CLOUDFLARE_ACCOUNT_ID");
  const token = env("CLOUDFLARE_API_TOKEN");
  if (account && token) {
    list.push({
      name: "cloudflare",
      baseUrl: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/v1`,
      key: token,
      model: "@cf/openai/gpt-oss-120b",
      capField: "max_tokens",
      resetsAtMidnight: true, // UTC
    });
  }
  return list;
}

// When a refusal means the provider is used up for the day, returns the time it
// is worth trying again, else null. `body` is only searched, never passed on.
export function outUntil(provider, status, retryAfter, body, now = Date.now()) {
  const seconds = Number(retryAfter) > 0 ? Number(retryAfter) : 0;
  const daily =
    /daily free allocation/i.test(body) ||
    (status === 429 && (seconds * 1000 > 10 * MINUTE || /per day|\((TPD|RPD)\)|daily/i.test(body)));
  if (!daily) return null;
  if (seconds) return now + Math.min(seconds * 1000, DAY);
  return provider.resetsAtMidnight ? (Math.floor(now / DAY) + 1) * DAY : now + HOUR;
}
