// "Hire a hustler": drafts the player's next sales line with an agent network that
// ANOTHER site publishes. The runtime fetches that network and runs it in this
// browser, with this site's router. Works from dist/, like buyers.js.
import { ownKey } from './buyers.js';
import { Engine } from './runtime/engine.js';
import { RemoteRegistry } from './runtime/remote.js';
import { DeadlineClock, dispatchToolCall } from './runtime/runner.js';

const NETWORK = 'street_seller';
// The relay takes this much from the hustler's agent. The latest lines matter most.
const MAX_TRANSCRIPT = 4000;
const TIME_LIMIT_MS = 90_000; // as in the runtime's own turns

function coded(code, message, cause) {
  const error = new Error(message, { cause });
  error.code = code;
  return error;
}

/**
 * gameId   part of the shared contract; never sent anywhere from here
 * confirm  async ({ origin, purpose, url }) => boolean, asked before every draft
 * byok     { key } sends the model request straight to the manifest's byok_router
 * siteUrl  the folder with this site's agent-manifest.json
 */
export function createHustler({ confirm, byok, siteUrl = new URL('./', import.meta.url).href }) {
  if (typeof confirm !== 'function') throw new Error('createHustler needs a confirm function');
  // The page is the caller. It borrows one published network of this site for the
  // manifest's peer policy, the router, the model and the step limit.
  let engine = new Engine({ originUrl: siteUrl, networkName: 'naive_buyer', byokKey: ownKey(byok) });
  let stop = null; // ends the draft being written

  async function run(transcript, signal) {
    const { trace } = engine;
    const composition = {
      remoteCalls: 0,
      peerCalls: new Map(),
      maxRemoteCalls: 1, // the hustler may not call further networks
      maxCallsPerPeer: 1,
      agentCalls: 0,
      maxAgentCalls: 2,
      deadline: Date.now() + TIME_LIMIT_MS,
    };
    const clock = (composition.clock = new DeadlineClock(composition));
    // Aborting the runtime's own clock stops a running model call and any later one.
    stop = (reason) => clock.controller.abort(reason);
    const onAbort = () => stop(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    // The runtime leaves out a call that would loop or go over a limit and carries
    // on. Here that means the other site changed its network, so the player is told.
    const onTrace = ({ detail }) => {
      if (detail.kind === 'composition_skip') stop(coded('SECOND_SITE', "The hustler's network calls back into this game (a composition cycle), so it was stopped."));
      if (detail.kind === 'composition_limit') stop(coded('SECOND_SITE', `The hustler was stopped: ${detail.reason}.`));
    };
    trace.addEventListener('event', onTrace);

    try {
      if (!engine.top?.network) await engine.loadTop();
      clock.signal.throwIfAborted();
      const { top } = engine;
      const [folder] = top.manifest.allowed_peers;
      if (!folder) throw coded('SECOND_SITE', 'This site lists no second site.');
      const url = `${folder}/${NETWORK}`;
      const { origin, host } = new URL(url);

      let denied = false;
      engine.onConsent = async ({ peerOrigin }) => {
        if (peerOrigin !== host) return 'decline'; // nothing but the hustler's own site
        const yes = await confirm({
          origin,
          url,
          purpose: `Load the "${NETWORK}" agent from this site and run it in your browser. The site gets a request for its public files, not your chat. The chat so far goes to ${byok ? 'your AI provider' : "this game's AI relay"}.`,
        });
        denied = yes !== true;
        return denied || clock.signal.aborted ? 'decline' : 'allow';
      };

      const chain = [RemoteRegistry.keyOf(top.base, top.network.name)];
      const ctx = engine._makeCtx({ ...top, slyData: {}, chain, composition, isTop: true });
      let result;
      try {
        // What the runtime runs when an agent calls a partner network: budget,
        // consent, peer policy, cycle check, fetch, validation, then the agent.
        result = await dispatchToolCall(ctx, { kind: 'remote', url, label: NETWORK }, { request: transcript }, null, chain);
      } catch (error) {
        clock.signal.throwIfAborted();
        // toolResult marks a failure while the agent ran, such as a relay error.
        if (error.toolResult) throw error.cause;
        throw coded('SECOND_SITE', `The hustler's site could not be used: ${error.message}`, error);
      }
      if (denied) throw coded('DENIED_ORIGIN', `You did not allow contact with ${origin}, so no line was drafted.`);
      clock.signal.throwIfAborted();
      // A plain string is the runtime's reason for not making the call.
      if (typeof result === 'string') throw coded('SECOND_SITE', result);
      const text = result.text.trim();
      if (!text) throw new Error('The hustler had nothing to say. Try again.');
      return { text };
    } finally {
      clock.end();
      signal?.removeEventListener('abort', onAbort);
      trace.removeEventListener('event', onTrace);
      stop = null;
    }
  }

  return {
    // `transcript` is what was said, as plain text. Nothing is sent to a buyer.
    async draft(transcript, { signal } = {}) {
      if (!engine) throw new Error('This hustler has left.');
      if (stop) throw new Error('The hustler is still working on a line.');
      signal?.throwIfAborted();
      const said = String(transcript ?? '').trim();
      const recent = said.length > MAX_TRANSCRIPT ? said.slice(-MAX_TRANSCRIPT).replace(/^.*\n/, '') : said;
      return run(recent || 'Nothing has been said yet.', signal);
    },
    dispose() {
      stop?.(new DOMException('The hustler was sent away.', 'AbortError'));
      engine = null; // with the key and everything it remembers
    },
  };
}
