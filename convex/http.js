import { httpRouter } from "convex/server";
import { deal } from "./deal";
import { completions, preflight } from "./relay";

const http = httpRouter();
http.route({ path: "/llm/v1/chat/completions", method: "POST", handler: completions });
http.route({ path: "/llm/v1/chat/completions", method: "OPTIONS", handler: preflight });
http.route({ path: "/deal", method: "POST", handler: deal });
http.route({ path: "/deal", method: "OPTIONS", handler: preflight });

export default http;
