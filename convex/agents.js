// ============================================================================
// PUBLISHED AGENTS ALLOWLIST
//
// The relay only serves requests whose system instructions and tools are equal
// to one of these entries. published.json is GENERATED from the files in public/
// and second-site/ by scripts/build-agents.mjs; do not edit it, run the script.
//
// Everything there is PUBLIC. Never put the guarded spending limit, or anything
// derived from it, in this file or in any file it imports.
// ============================================================================
import published from "./published.json";

export const AGENTS = published;

// Tool names that run another agent instead of acting on the server.
export const HELPERS = new Set(AGENTS.filter((a) => a.helper && a.buyer).map((a) => a.agent));

// The agent of the second site, which drafts lines for the player. It belongs to no
// buyer, so a request that names one never matches it and it is never ranked.
export const isHustler = (agent) => agent.buyer === null;
