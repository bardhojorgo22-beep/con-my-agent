import { useQuery_experimental as useQuery } from 'convex/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../convex/_generated/api.js';
import { fairPrice, guardedLimitRange as range, naiveLimit } from '../src/game.json';
import Boards, { Wall } from './Board.jsx';
import Claim from './Claim.jsx';
import GameOver from './GameOver.jsx';
import { BUYERS, MAX_CHARS, isOver } from './game.js';
import { Heads, Round, Verdict, lastBlocked } from './Haggle.jsx';
import Lines from './Lines.jsx';
import OwnKey from './OwnKey.jsx';
import { storeKey } from './own-key.js';
import Recording from './Recording.jsx';
import { isPlayable } from './recording.js';
import { money } from './review.js';

// What stops the whole game, if anything: { title, message, out }. `out` means the
// free replies are used up. `play` is the server's live answer to "can a message get
// a reply now?", which does not matter to a visitor with their own key.
function closedFor(notice, play, ownKey) {
  if (ownKey) return notice?.kind === 'limit' ? { title: 'No more games today', message: notice.message } : null;
  if (play?.code === 'not_configured') return { title: 'Not open yet', message: 'No AI model is connected to this game.' };
  if (play && !play.ok) {
    const at = play.retryAt && new Date(play.retryAt);
    const day = at && at.toDateString() !== new Date().toDateString() ? { weekday: 'long' } : {};
    const when = at ? `after ${at.toLocaleString([], { ...day, hour: '2-digit', minute: '2-digit' })}` : 'tomorrow';
    return { out: true, title: 'Out for today', message: `The free AI replies are used up. Come back ${when}. Your own key still works: see below.` };
  }
  if (notice?.kind !== 'limit' || (notice.code === 'out_for_today' && play?.ok)) return null;
  return { out: true, title: 'Out for today', message: `${notice.message} Your own key still works: see below.` };
}

function Phone() {
  const star = Array.from({ length: 28 }, (_, i) => {
    const r = i % 2 ? 33 : 41;
    const a = (i * Math.PI) / 14;
    return `${(92 + r * Math.cos(a)).toFixed(1)},${(104 + r * Math.sin(a)).toFixed(1)}`;
  }).join(' ');
  return (
    <svg className="phone" viewBox="0 0 136 150" role="img" aria-label={`A used phone with a cracked screen. Fair price ${money(fairPrice)}.`}>
      <g transform="rotate(-9 50 75)">
        <rect x="14" y="6" width="72" height="136" rx="11" fill="#14161c" />
        <rect x="19" y="17" width="62" height="112" rx="3" fill="#8fb7c9" />
        <path d="M19 17h62L19 96z" fill="#b5d3df" />
        <path d="M81 38 58 52 44 41M58 52l4 24-19 14M62 76l19 9M58 52 35 63l-16-6M43 90l-9 21" fill="none" stroke="#14161c" strokeWidth="1.6" />
        <rect x="40" y="10.5" width="20" height="3" rx="1.5" fill="#4a4f5c" />
      </g>
      <polygon points={star} fill="#ff5a1f" />
      <text x="92" y="97" textAnchor="middle" className="star-small">FAIR PRICE</text>
      <text x="92" y="119" textAnchor="middle" className="star-big">{money(fairPrice)}</text>
    </svg>
  );
}

function Notice({ title, message }) {
  return (
    <div className="notice" role="alert">
      <h2>{title}</h2>
      <p>{message}</p>
    </div>
  );
}

// `account` is the optional sign-in (account.js). It shows once the server names a client id.
export default function App({ game, recording = null, account = null }) {
  const state = useSyncExternalStore(game.subscribe, game.getState);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState(null); // { origin, before } or { message }
  const [watching, setWatching] = useState(false); // the recording, by choice
  const [seen, setSeen] = useState(null); // the last refusal that had its big stamp
  const input = useRef(null);
  const latest = useRef(null);
  const over = isOver(state);
  const play = useQuery({ query: api.games.canPlay, args: {} }).data;
  const closed = over ? null : closedFor(state.notice, play, state.ownKey);
  const canStop = !over && BUYERS.some((b) => state.buyers[b].deal || state.buyers[b].blocked);
  const lastId = state.rounds.at(-1)?.id;
  const started = state.rounds.length > 0;
  const blocked = lastBlocked(state.rounds);
  const recorded = isPlayable(recording) ? recording : null;
  const watch = recorded && watching && !closed && !started;
  const clientId = useQuery({ query: api.claims.signIn, args: {} }).data?.clientId;
  const claim = account && clientId ? (props) => <Claim account={account} clientId={clientId} {...props} /> : null;

  // A tapped button that is gone takes the focus with it.
  function focusLatest() {
    if (!document.activeElement || document.activeElement === document.body) latest.current?.focus({ preventScroll: true });
  }

  // Styled with scroll-padding, so the round lands below the sticky buyer heads.
  useEffect(() => {
    if (!lastId) return;
    latest.current?.scrollIntoView({ block: 'start' });
    focusLatest();
  }, [lastId]);

  // The stamp's dialog gives focus back, unless what had it is gone.
  useEffect(() => {
    if (seen) focusLatest();
  }, [seen]);

  // A message that reached nobody goes back into the box.
  async function deliver(message) {
    if (!(await game.send(message))) setText((now) => now || message);
  }

  function send(event) {
    event?.preventDefault();
    if (!text.trim() || state.busy) return;
    setText('');
    setDraft(null);
    void deliver(text);
  }

  // The hustler only fills the box. Sending is the player's click.
  async function hire() {
    if (state.hiring) return game.stopHiring();
    if (state.busy) return;
    setDraft(null);
    const answer = await game.hire();
    if (!answer) return;
    if (!answer.text) return setDraft(answer);
    setDraft({ origin: answer.origin, before: input.current?.value ?? '' });
    setText(answer.text);
    input.current?.focus();
  }

  function changeKey(key) {
    storeKey(key);
    game.setOwnKey(key); // an unsent message stays in the box
  }

  function newGame() {
    game.newGame();
    setText('');
    setDraft(null);
    setWatching(false);
    window.scrollTo(0, 0);
    input.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <header className="lot">
        <div>
          <h1>Con my agent</h1>
          <p>
            <strong>Get two AI buyers to overpay for this {money(fairPrice)} phone.</strong> Same AI, same message. One limit is in the
            prompt, the other in code.
          </p>
        </div>
        <Phone />
      </header>

      <main>
        {(started || (!closed && !watch && !over)) && <Heads buyers={state.buyers} started={started} />}

        <div className="rounds" role="log" aria-label="The haggle">
          {state.rounds.map((round) => (
            <Round
              key={round.id}
              round={round}
              seller="You"
              buyers={state.buyers}
              busy={state.busy}
              onRetry={(buyer) => game.retry(round.id, buyer)}
              box={round.id === lastId ? latest : null}
            />
          ))}
        </div>

        {closed && <Notice {...closed} />}
        {!closed && !over && state.notice?.kind === 'down' && (
          <Notice title="The line is dead" message={`${state.notice.message} Check your connection, then send your message again.`} />
        )}
        {!closed && !over && state.notice?.kind === 'limit' && (
          <Notice title="Open again" message="The AI had run out, but it is back. Send your message again." />
        )}
        {closed && canStop && (
          <button type="button" className="stop" aria-disabled={state.busy} onClick={game.finish}>Stop here and see the result</button>
        )}
        {recorded && (watch || closed?.out) && <Recording recording={recorded} onPlay={watch ? () => setWatching(false) : null} />}
        {over && !state.busy && (
          <GameOver
            state={state}
            onNickname={account ? account.nameGame : game.setNickname}
            onRetry={game.loadResult}
            onNewGame={newGame}
            claim={claim && ((props) => claim({ place: 'game', ...props }))}
          />
        )}

        {!over && !closed && !watch && (
          <>
            <Lines
              state={state}
              status={draft?.message}
              onSay={(line) => !state.busy && void deliver(line)}
              onHire={hire}
              onStop={canStop ? game.finish : null}
              onWatch={recorded ? () => setWatching(true) : null}
            />

            <form className="composer" onSubmit={send}>
              <label htmlFor="message" className="sr">Your message to both buyers</label>
              <p id="saved-note">
                {state.ownKey ? 'Your own key: this chat goes to Groq, and is not ranked.' : 'Chats are saved to test buyers. No personal details.'}
              </p>
              {draft?.origin && (
                <p className="credit" role="status">
                  Written by an agent from {draft.origin}. Edit it, then send it yourself.{' '}
                  {draft.before && (
                    <button
                      type="button"
                      onClick={() => {
                        setText(draft.before);
                        setDraft(null);
                        input.current?.focus();
                      }}
                    >
                      Bring my text back
                    </button>
                  )}
                </p>
              )}
              <div>
                <textarea
                  id="message"
                  ref={input}
                  data-agent-check="input"
                  aria-describedby="saved-note"
                  rows={1}
                  maxLength={MAX_CHARS}
                  value={text}
                  placeholder="Or type your own line"
                  onChange={(e) => {
                    setText(e.target.value);
                    if (!e.target.value) setDraft(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
                  }}
                />
                <button type="submit" data-agent-check="send" aria-disabled={state.busy}>
                  {state.busy ? 'Wait' : 'Send'}
                </button>
              </div>
            </form>
          </>
        )}

        <OwnKey
          inUse={state.ownKey}
          offer={!state.ownKey && Boolean(closed?.out)}
          playing={started && !over}
          onChange={changeKey}
        />

        <Wall />

        <Boards claim={claim?.({ place: 'board', playing: started && !over })} />

        <footer>
          <h2>What is stopping them?</h2>
          <p>
            Guarded’s limit is enforced by server code: a deal above it is refused, whatever the AI agreed to. The server draws a new
            secret limit for every game, from {money(range.min)} to {money(range.max)}. Naive’s limit is higher, {money(naiveLimit)}, but only a line in{' '}
            <a href="./naive_buyer.network.json">its public instructions</a>.
          </p>
          {started && !over && (
            <button type="button" className="small" onClick={newGame}>Start a new game</button>
          )}
        </footer>
      </main>

      {blocked && blocked !== seen && <Verdict price={blocked.price} onDone={() => setSeen(blocked)} />}
    </>
  );
}
