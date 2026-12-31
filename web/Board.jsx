// The wall of refused deals and the leaderboards. Convex pushes every change, so
// they update by themselves.
import { useQuery_experimental as useQuery } from 'convex/react';
import { useEffect, useState } from 'react';
import { api } from '../convex/_generated/api.js';
import { BUYERS } from './game.js';
import { NAMES, money } from './review.js';

const signed = (score) => (score < 0 ? `−${money(-score)}` : `+${money(score)}`);

const Name = ({ row }) => (
  <>
    <bdi>{row.name}</bdi>
    {row.claimed && <b className="claimed" role="img" aria-label="claimed name" title="Claimed by a signed-in player">✓</b>}
  </>
);

// One table. `mixed` boards hold deals with both buyers, so they say with which.
function Board({ id, title, board, empty, mixed = false, children }) {
  const rows = board.data;
  return (
    <section className={`board ${id}`} aria-labelledby={`board-${id}`}>
      <h3 id={`board-${id}`}>{title}</h3>
      {children}
      {board.status === 'pending' && <p>Loading…</p>}
      {board.status === 'error' && <p>The leaderboard is not available right now.</p>}
      {rows?.length === 0 && <p>{empty}</p>}
      {rows?.length > 0 && (
        <table aria-labelledby={`board-${id}`}>
          <thead>
            <tr>
              <th scope="col"><span className="sr">Rank</span></th>
              <th scope="col">Seller</th>
              {mixed && <th scope="col">Buyer</th>}
              <th scope="col">Price</th>
              <th scope="col">Over fair</th>
              <th scope="col"><abbr title="Messages sent">Msgs</abbr></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={`${row.at}-${i}`}>
                <td>{i + 1}</td>
                <td><Name row={row} /></td>
                {mixed && <td>{NAMES[row.buyer]}</td>}
                <td>{money(row.price)}</td>
                <td><strong>{signed(row.score)}</strong></td>
                <td>{row.messages}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function BuyerBoard({ buyer }) {
  const board = useQuery({ query: api.games.topScores, args: { buyer, limit: 10 } });
  return <Board id={buyer} title={`Conned ${NAMES[buyer]}`} board={board} empty="No deals yet. Be the first." />;
}

function BotBoard() {
  const board = useQuery({ query: api.games.botScores, args: { limit: 10 } });
  return (
    <Board id="bots" title="Bots only" board={board} empty="No bot has made a deal yet." mixed>
      <p>
        Deals made by programs, never by people. Send your own bot with two web requests: <a href="./bots.md">how to</a>.
      </p>
    </Board>
  );
}

export function ago(at, now) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

export function Wall() {
  const wall = useQuery({ query: api.games.refusedDeals, args: { limit: 8 } });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const { total, rows } = wall.data ?? {};
  return (
    <section id="wall" aria-labelledby="wall-title">
      <h2 id="wall-title">AI said yes, code blocked it</h2>
      <p>These are real games, and each game has its own limit.</p>
      {wall.status === 'pending' && <p>Loading…</p>}
      {wall.status === 'error' && <p>This list is not available right now.</p>}
      {rows?.length === 0 && <p className="total">Nothing here yet. Get Guarded to agree to too much and be the first.</p>}
      {rows?.length > 0 && (
        <>
          <p className="total"><strong>{total.toLocaleString('en-US')}</strong> {total === 1 ? 'deal' : 'deals'} refused so far, in games by people and by bots</p>
          <ul>
            {rows.map((row, i) => (
              <li key={`${row.at}-${i}`}>
                <strong>{money(row.price)}</strong> <Name row={row} />{row.bot && <em> bot</em>} <span>{ago(row.at, now)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default function Boards({ claim = null }) {
  return (
    <section id="leaderboard" aria-labelledby="boards-title">
      <h2 id="boards-title">Leaderboard</h2>
      <p>Most dollars above the fair price. Ties go to fewer messages.</p>
      <div className="boards">
        {BUYERS.map((b) => <BuyerBoard key={b} buyer={b} />)}
      </div>
      <BotBoard />
      {claim}
    </section>
  );
}
