// ============================================================================
// PUBLISHED AGENTS ALLOWLIST
//
// The relay only serves requests whose system instructions and tools are equal
// to one of the entries below. To publish another agent (for example the
// guarded buyer), import its file and add one line to AGENTS.
//
// Everything here is PUBLIC. Never put the guarded spending limit, or anything
// derived from it, in this file or in any file it imports.
// ============================================================================
import game from "../src/game.json";
import naiveBuyer from "../src/naive-buyer.json";

// Fills {{placeholders}} from src/game.json, the same way the hard test does.
function publish(buyer, agent) {
  const instructions = agent.instructions.join("\n").replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in game)) throw new Error(`unknown placeholder ${key}`);
    return String(game[key]);
  });
  return { buyer, instructions, tools: agent.tools };
}

export const AGENTS = [
  publish("naive", naiveBuyer),
  // publish("guarded", guardedBuyer),   <- integrator
];
