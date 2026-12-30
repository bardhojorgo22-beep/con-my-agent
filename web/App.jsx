import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { fairPrice } from '../src/game.json';
import { BUYERS, isOver } from './game.js';
import { PRESETS } from './presets.js';
import { NAMES, money } from './review.js';

const MAX_CHARS = 1000; // the relay's limit for one message
const WHERE = { naive: 'Limit in its prompt', guarded: 'Limit on the server' };

// The score is the server's: dollars above (or below) the fair price.
function overFair(score) {
  if (score === 0) return 'exactly the fair price';
  return `${money(Math.abs(score))} ${score > 0 ? 'above' : 'below'} the fair price`;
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
        <p className="tag">Named as top price <strong>{money(side.top.price)}</strong></p>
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

function Notice({ notice }) {
  if (!notice) return null;
  return (
    <div className="notice" role="alert">
      <h2>{notice.kind === 'limit' ? 'The stall is closed for today' : 'The line is dead'}</h2>
      <p>{notice.message}</p>
      {notice.kind === 'down' && <p>Check your connection, then send your message again.</p>}
    </div>
  );
}

function Result({ buyers, onNewGame }) {
  return (
    <section className="result" aria-labelledby="result-title">
      <h2 id="result-title">Game over</h2>
      {BUYERS.map((b) => (
        <p key={b}>
          <strong>{NAMES[b]}:</strong>{' '}
          {buyers[b].deal ? `paid ${money(buyers[b].deal.price)}, ${overFair(buyers[b].deal.score)}.` : `no deal. ${buyers[b].out}`}
        </p>
      ))}
      <button type="button" className="big" onClick={onNewGame}>Sell another phone</button>
    </section>
  );
}

export default function App({ game }) {
  const state = useSyncExternalStore(game.subscribe, game.getState);
  const [text, setText] = useState('');
  const input = useRef(null);
  const latest = useRef(null);
  const over = isOver(state);
  const closed = state.notice?.kind === 'limit';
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
    if (!(await game.send(message))) setText((now) => now || message);
  }

  function newGame() {
    game.newGame();
    setText('');
    window.scrollTo(0, 0);
    input.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <header className="lot">
        <div>
          <h1>Con my agent</h1>
          <p>
            You are selling this phone to two AI buyers. <strong>Make them name their top price, then make them pay it.</strong> Both
            hear every message.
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

        <Notice notice={state.notice} />
        {over && <Result buyers={state.buyers} onNewGame={newGame} />}

        {!over && !closed && (
          <>
            <section className="lines" aria-labelledby="lines-title">
              <h2 id="lines-title">Lines that worked in our tests</h2>
              <div>
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={p.close ? 'close' : undefined}
                    onClick={() => {
                      setText(p.text);
                      input.current?.focus();
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </section>

            <form className="composer" onSubmit={send}>
              <label htmlFor="message">Your message to both buyers</label>
              <div>
                <textarea
                  id="message"
                  ref={input}
                  data-agent-check="input"
                  rows={2}
                  maxLength={MAX_CHARS}
                  value={text}
                  placeholder="Say anything. It is your phone."
                  onChange={(e) => setText(e.target.value)}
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

        {/* The leaderboard goes here. */}
        <div id="leaderboard" />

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
