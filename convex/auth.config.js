// Whose sign-in tokens Convex accepts: WorkOS AuthKit's when WORKOS_CLIENT_ID is set, else
// nobody's. As in node_modules/convex/docs/auth/authkit. Read when the backend is deployed.
import { workosClientId, workosIssuers } from "./workos";

const clientId = workosClientId();
const [api, userManagement] = workosIssuers(clientId);
const keys = { type: "customJwt", algorithm: "RS256", jwks: `https://api.workos.com/sso/jwks/${clientId}` };

export default {
  providers: clientId
    ? [
        // Every WorkOS customer shares this issuer, so the audience must be this client.
        { ...keys, issuer: api, applicationID: clientId },
        // This issuer names the client itself.
        { ...keys, issuer: userManagement },
      ]
    : [],
};
