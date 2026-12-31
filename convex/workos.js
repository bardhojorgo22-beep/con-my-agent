// The optional sign-in's one setting. No imports: auth.config.js uses this file too.

// The WorkOS client id (public, not a secret), or null when sign-in is off. Anything that
// is not a client id, such as "off", counts as not set.
//
// Convex refuses a push when auth.config.js reads a variable that is not set: the server
// answers AuthConfigMissingEnvironmentVariable. The catch is for that read. Should a push
// be refused all the same, `npx convex env set WORKOS_CLIENT_ID off` satisfies the check
// and leaves sign-in off.
export function workosClientId() {
  try {
    const id = process.env.WORKOS_CLIENT_ID ?? "";
    return /^client_[A-Za-z0-9]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// The two issuers WorkOS signs access tokens as.
export const workosIssuers = (clientId) => ["https://api.workos.com/", `https://api.workos.com/user_management/${clientId}`];
