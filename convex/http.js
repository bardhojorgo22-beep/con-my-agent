import { httpRouter } from "convex/server";
import { completions, preflight } from "./relay";

const http = httpRouter();
http.route({ path: "/llm/v1/chat/completions", method: "POST", handler: completions });
http.route({ path: "/llm/v1/chat/completions", method: "OPTIONS", handler: preflight });

export default http;
