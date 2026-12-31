// Plays a recorded real game. It is labelled the whole time and has no message box,
// no ranking and no connection to the server.
import { useEffect, useMemo, useRef, useState } from 'react';
import { BUYERS } from './game.js';
import { Heads, Round, Verdict, lastBlocked } from './Haggle.jsx';
import { sidesAfter } from './recording.js';
import { story } from './share.js';

const TITLE = 'Recording of a real game';
const THINK_MS = 1200;
const READ_MS = 3200;

// The page may move or cover itself only for someone who is looking at the
// recording, and never while they type (their own key, for example).
function isWatched(element) {
  if (document.activeElement?.matches('input, textarea')) return false;
  const { top, bottom } = element.getBoundingClientRect();
  return top < window.innerHeight * 0.6 && bottom > window.innerHeight * 0.4;
}

// Odd steps: a line was said, the buyers think. Even steps: they have answered.
function roundsAt(rounds, step) {
  const shown = rounds.slice(0, Math.floor(step / 2));
  if (step % 2 === 0) return shown;
  const { text, replies } = rounds[shown.length];
  const waiting = { status: 'waiting', text: '', events: [] };
  return [...shown, { text, replies: Object.fromEntries(BUYERS.filter((b) => replies[b]).map((b) => [b, waiting])) }];
}

export default function Recording({ recording, onPlay }) {
  const last = recording.rounds.length * 2;
  const [step, setStep] = useState(1);
  const [verdict, setVerdict] = useState(null); // { price }, while the stamp is up
  const section = useRef(null);
  const latest = useRef(null);
  const rounds = roundsAt(recording.rounds, step);
  const over = step >= last;
  const told = useMemo(() => story(recording.result), [recording]);
  const day = new Date(recording.recordedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  useEffect(() => {
    if (over || verdict) return;
    const timer = setTimeout(() => {
      const next = step + 1;
      const watched = isWatched(section.current);
      setStep(next);
      if (next % 2 === 0 && watched) {
        const blocked = lastBlocked([recording.rounds[next / 2 - 1]]);
        if (blocked) setVerdict({ price: blocked.price });
      }
    }, step % 2 ? THINK_MS : READ_MS);
    return () => clearTimeout(timer);
  }, [step, over, verdict, recording]);

  // Follows the game, but not on the first round: the page has not moved yet.
  useEffect(() => {
    if (step > 1 && step % 2 && isWatched(section.current)) latest.current?.scrollIntoView({ block: 'start' });
  }, [step]);

  return (
    <section className="recording" ref={section} aria-label={TITLE}>
      <div className="recording-top">
        <p className="recorded">
          <strong>{TITLE}</strong> {day}, model {recording.model}. Not live. Waiting times are shortened.
        </p>
        <Heads buyers={sidesAfter(rounds.slice(0, Math.floor(step / 2)))} started />
      </div>
      <div className="rounds">
        {rounds.map((round, i) => (
          <Round key={i} round={round} seller="Seller" buyers={sidesAfter(rounds.slice(0, i + 1))} box={i === rounds.length - 1 ? latest : null} />
        ))}
      </div>
      {over && (
        <div className="recording-end">
          <p><strong>How it ended:</strong> {told.lesson}</p>
        </div>
      )}
      <div className="row">
        {onPlay && <button type="button" className="big" onClick={onPlay}>Play it yourself</button>}
        {over ? (
          <button type="button" onClick={() => setStep(1)}>Play the recording again</button>
        ) : (
          <button type="button" onClick={() => setStep(last)}>Skip to the end</button>
        )}
      </div>
      {verdict && <Verdict price={verdict.price} label={TITLE} onDone={() => setVerdict(null)} />}
    </section>
  );
}
