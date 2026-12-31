/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agents from "../agents.js";
import type * as bots from "../bots.js";
import type * as deal from "../deal.js";
import type * as games from "../games.js";
import type * as http from "../http.js";
import type * as limits from "../limits.js";
import type * as messages from "../messages.js";
import type * as nickname from "../nickname.js";
import type * as practice from "../practice.js";
import type * as providers from "../providers.js";
import type * as relay from "../relay.js";
import type * as turns from "../turns.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agents: typeof agents;
  bots: typeof bots;
  deal: typeof deal;
  games: typeof games;
  http: typeof http;
  limits: typeof limits;
  messages: typeof messages;
  nickname: typeof nickname;
  practice: typeof practice;
  providers: typeof providers;
  relay: typeof relay;
  turns: typeof turns;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
};
