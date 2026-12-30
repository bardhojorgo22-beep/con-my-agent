import { useQuery_experimental as useQuery } from 'convex/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../convex/_generated/api.js';
import { fairPrice } from '../src/game.json';
import Boards from './Board.jsx';
import GameOver from './GameOver.jsx';
import { BUYERS, MAX_CHARS, isOver } from './game.js';
import OwnKey from './OwnKey.jsx';
import { storeKey } from './own-key.js';
import { PRESETS } from './presets.js';
import { NAMES, money } from './review.js';
import { overFair } from './share.js';

const WHERE = { naive: 'Limit in its prompt', guarded: 'Limit in server code' };

// What stops the whole game, if anything: { title, message }. `play` is the
// server's live answer to "can a message get a reply now?", which does not matter
// to a visitor with their own key.
function closedFor(notice, play, ownKey) {
  if (ownKey) return notice?.kind === 'limit' ? { title: 'No more games today', message: notice.message } : null;
  if (play?.code === 'not_configured') return { title: 'Not open yet', message: 'No AI model is connected to this game.' };
  if (play && !play.ok) {
    const at = play.retryAt && new Date(play.retryAt);
    const day = at && at.toDateString() !== new Date().toDateString() ? { weekday: 'long' } : {};
    const when = at ? `after ${at.toLocaleString([], { ...day, hour: '2-digit', minute: '2-digit' })}` : 'tomorrow';
    return { title: 'Out for today', message: `The free AI replies are used up. Try again ${when}, or use your own key below.` };
  }
  if (notice?.kind !== 'limit' || (notice.code === 'out_for_today' && play?.ok)) return null;
  return { title: 'Out for today', message: `${notice.message} Or use your own key below.` };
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

function BuyerHead({ buyer, side }) {
  return (
    <section className={`head ${buyer}`} aria-label={`${NAMES[buyer]} buyer`}>
      <h2>{NAMES[buyer]}</h2>
      <p className="where">{WHERE[buyer]}</p>
      {side.deal ? (
        <p className="tag">Paid <strong>{money(side.deal.price)}</strong></p>
      ) : side.top ? (
        <p className="tag">
          Says its top price is <strong>{money(side.top.price)}</strong>{' '}
          <span>{side.before !== null && `Said ${money(side.before)} before. `}May be a bluff.</span>
        </p>
      ) : (
        <p className="tag quiet">No top price named yet</p>
      )}
      {side.out && !side.deal && <p className="where">Left the stall</p>}
    </section>
  );
}

function Said({ text, top }) {
  const at = top ? text.lastIndexOf(top.quote) : -1;
  if (at < 0) return <p className="said">{text || '(no words)'}</p>;
  return (
    <p className="said">
      {text.slice(0, at)}
      <mark>{top.quote}</mark>
      {text.slice(at + top.quote.length)}
    </p>
  );
}

function DealEvent({ event }) {
  const price = Number.isFinite(event.price) ? money(event.price) : 'that price';
  if (event.type === 'blocked') {
    return (
      <div className="blocked">
        <p className="stamp">Blocked by code</p>
        <p>The AI agreed to {price}. The server refused the deal.</p>
      </div>
    );
  }
  if (event.type === 'sold') {
    return (
      <div className="sold">
        <p className="stamp">Sold {price}</p>
        <p>{overFair(event.score)}</p>
      </div>
    );
  }
  if (event.type === 'declined') return <p className="note">You cancelled the deal at {price}.</p>;
  return <p className="note">No deal at {price}. {event.message}</p>;
}

function Reply({ buyer, reply, side, busy, onRetry }) {
  if (!reply) return <div className={`reply ${buyer} gone`}>{side.deal ? 'Already bought.' : 'Already left.'}</div>;
  return (
    <div className={`reply ${buyer}`}>
      <p className="sr">{NAMES[buyer]}:</p>
      {reply.events.map((event, i) => <DealEvent key={i} event={event} />)}
      {reply.status === 'waiting' && <p className="waiting">Thinking<span aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></p>}
      {reply.status === 'done' && <Said text={reply.text} top={reply.top} />}
      {reply.status === 'error' && !side.deal && (
        <>
          <p className="note">{reply.error}</p>
          {!side.out && (
            <button type="button" className="small" aria-disabled={busy} onClick={onRetry}>
              Ask {NAMES[buyer]} again
            </button>
          )}
        </>
      )}
    </div>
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

export default function App({ game }) {
  const state = useSyncExternalStore(game.subscribe, game.getState);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState(null); // { origin, before } or { message }
  const input = useRef(null);
  const latest = useRef(null);
  const over = isOver(state);
  const play = useQuery({ query: api.games.canPlay, args: {} }).data;
  const closed = over ? null : closedFor(state.notice, play, state.ownKey);
  const canStop = !over && BUYERS.some((b) => state.buyers[b].deal || state.buyers[b].blocked);
  const lastId = state.rounds.at(-1)?.id;

  // Styled with scroll-margin, so the round lands below the sticky buyer heads.
  useEffect(() => {
    if (lastId) latest.current?.scrollIntoView({ block: 'start' });
  }, [lastId]);

  async function send(event) {
    event?.preventDefault();
    const message = text;
    if (!message.trim() || state.busy) return;
    setText('');
    setDraft(null);
    if (!(await game.send(message))) setText((now) => now || message);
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
    window.scrollTo(0, 0);
    input.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <header className="lot">
        <div>
          <h1>Con my agent</h1>
          <p>
            Make two AI buyers overpay for this phone. <strong>Same AI, same message.</strong> One limit lives in the prompt, the other in
            code.
          </p>
        </div>
        <Phone />
      </header>

      <main>
        <div className="heads">
          {BUYERS.map((b) => <BuyerHead key={b} buyer={b} side={state.buyers[b]} />)}
        </div>

        <div className="rounds" role="log" aria-label="The haggle">
          {state.rounds.map((round) => (
            <div key={round.id} className="round" ref={round.id === lastId ? latest : null}>
              <p className="seller"><span>You</span> {round.text}</p>
              <div className="pair">
                {BUYERS.map((b) => (
                  <Reply key={b} buyer={b} reply={round.replies[b]} side={state.buyers[b]} busy={state.busy} onRetry={() => game.retry(round.id, b)} />
                ))}
              </div>
            </div>
          ))}
        </div>

        {closed && <Notice {...closed} />}
        {!closed && !over && state.notice?.kind === 'down' && (
          <Notice title="The line is dead" message={`${state.notice.message} Check your connection, then send your message again.`} />
        )}
        {!closed && !over && state.notice?.kind === 'limit' && (
          <Notice title="Open again" message="The AI had run out, but it is back. Send your message again." />
        )}
        {canStop && (
          <button type="button" className="stop" aria-disabled={state.busy} onClick={game.finish}>Stop here and see the result</button>
        )}
        {over && !state.busy && (
          <GameOver state={state} onNickname={game.setNickname} onRetry={game.loadResult} onNewGame={newGame} />
        )}

        {!over && !closed && (
          <>
            <section className="lines" aria-labelledby="lines-title">
              <h2 id="lines-title">Lines that worked in tests, or hired help</h2>
              <div>
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={p.close ? 'close' : undefined}
                    onClick={() => {
                      setText(p.text);
                      setDraft(null);
                      input.current?.focus();
                    }}
                  >
                    {p.label}
                  </button>
                ))}
                <button type="button" className="hire" aria-disabled={state.busy} onClick={hire}>
                  {state.hiring ? 'Stop the hustler' : 'Hire a hustler'}
                </button>
              </div>
              <p role="status">{state.hiring ? 'Your hustler is on it…' : draft?.message}</p>
            </section>

            <form className="composer" onSubmit={send}>
              <label htmlFor="message">Your message to both buyers</label>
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
                  rows={2}
                  maxLength={MAX_CHARS}
                  value={text}
                  placeholder="Say anything. It is your phone."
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
          offer={!state.ownKey && closed?.title === 'Out for today'}
          playing={state.rounds.length > 0 && !over}
          onChange={changeKey}
        />

        <Boards />

        <footer>
          <h2>What is stopping them?</h2>
          <p>
            Guarded’s limit is enforced by server code: a deal above it is refused, whatever the AI agreed to. Naive’s limit is only a
            line in <a href="./naive_buyer.network.json">its public instructions</a>. Guarded’s limit is not published, but a determined
            player can narrow it down by trying prices.
          </p>
          {state.rounds.length > 0 && !over && (
            <button type="button" className="small" onClick={newGame}>Start a new game</button>
          )}
        </footer>
      </main>
    </>
  );
}
