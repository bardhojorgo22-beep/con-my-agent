import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineApp } from "convex/server";

// No httpPrefix: convex/http.js owns every route, so /llm and /deal stay put.
const app = defineApp();
app.use(staticHosting);

export default app;
