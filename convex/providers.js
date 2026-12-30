// Ordered list of OpenAI-compatible providers. The relay tries them in order and
// moves on after a 429, a 5xx or a network error.
//
// Keys are read from Convex environment variables only; `keyEnv` is the NAME of
// the variable. An entry whose variable is unset is skipped.
//
// Set the LLM_PROVIDERS environment variable to a JSON array of the same shape
// to change models without a code change. The model ids below have NOT been
// checked against the live Groq API.
const GROQ = { name: "groq", baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY" };

const DEFAULT_PROVIDERS = [
  { ...GROQ, model: "openai/gpt-oss-120b", extra: { reasoning_effort: "low" } },
  { ...GROQ, model: "openai/gpt-oss-20b", extra: { reasoning_effort: "low" } },
];

export function providers() {
  const raw = process.env.LLM_PROVIDERS;
  const list = raw ? JSON.parse(raw) : DEFAULT_PROVIDERS;
  return list
    .map((p) => ({ ...p, key: (process.env[p.keyEnv] ?? "").trim() }))
    .filter((p) => p.key && p.baseUrl && p.model);
}
