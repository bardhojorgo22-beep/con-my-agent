import { useEffect, useMemo, useRef, useState } from 'react';
import { BUYERS } from './game.js';
import { NAMES } from './review.js';
import { makeCard, shareText, story } from './share.js';

function Share({ told }) {
  const [card, setCard] = useState(null); // { file, url }
  const [status, setStatus] = useState('');
  const { host, origin, pathname } = window.location;
  const text = shareText(told, origin + pathname);

  // Drawn ahead of the click: browsers open the share sheet only right after one.
  useEffect(() => {
    let url;
    let gone = false;
    makeCard(told, host).then(
      (file) => {
        if (!file || gone) return;
        url = URL.createObjectURL(file);
        setCard({ file, url });
      },
      () => {}, // no image; the text can still be shared
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [told, host]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied.');
    } catch {
      setStatus('Your browser did not allow copying. Select the text above instead.');
    }
  }

  async function share() {
    const withImage = { files: [card?.file], text };
    try {
      await navigator.share(card && navigator.canShare?.(withImage) ? withImage : { text });
    } catch (error) {
      if (error.name !== 'AbortError') setStatus('Sharing did not work. Save the image or copy the text.');
    }
  }

  return (
    <section className="share" aria-labelledby="share-title">
      <h3 id="share-title">Share this game</h3>
      {card && <img src={card.url} width="1080" height="1080" alt={`Share card: ${told.hero.join(' ')} Naive: ${told.sides.naive} Guarded: ${told.sides.guarded}`} />}
      <p className="share-text">{text}</p>
      <div className="row">
        {navigator.share && <button type="button" onClick={share}>Share</button>}
        {card && <a className="button" href={card.url} download="con-my-agent.png">Save image</a>}
        <button type="button" onClick={copy}>Copy text</button>
      </div>
      <p role="status">{status}</p>
    </section>
  );
}

// `claim` renders the optional sign-in for a name, or is null while there is none.
function Nickname({ nickname, onSave, claim }) {
  const [typed, setTyped] = useState(nickname?.typed ?? '');
  if (nickname?.status === 'saved') {
    return (
      <>
        <p role="status">Saved. This game is listed as <strong><bdi>{nickname.name}</bdi></strong>.</p>
        {claim?.({ typed: nickname.name })}
      </>
    );
  }
  const saving = nickname?.status === 'saving';
  return (
    <>
      <form
        className="nickname"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed.trim() && !saving) onSave(typed);
        }}
      >
        <label htmlFor="nickname">Leaderboard nickname (optional)</label>
        <div>
          <input
            id="nickname"
            value={typed}
            maxLength={20}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="nickname-hint nickname-error"
            aria-invalid={nickname?.status === 'error'}
            onChange={(e) => setTyped(e.target.value)}
          />
          <button type="submit" aria-disabled={saving}>{saving ? 'Saving' : 'Save'}</button>
        </div>
        <p id="nickname-hint" className="where">Make one up, not your real name. It is public and cannot be changed. Without one you stay Anonymous.</p>
        <p id="nickname-error" role="alert">{nickname?.status === 'error' ? nickname.message : ''}</p>
      </form>
      {claim?.({ typed, canUse: !saving })}
    </>
  );
}

export default function GameOver({ state, onNickname, onRetry, onNewGame, claim = null }) {
  const { result, resultFailed, ownKey } = state;
  const told = useMemo(() => result && story(result), [result]);
  const title = useRef(null);
  // The message box is gone, so keyboard and screen reader users land here.
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  return (
    <section className="result" aria-labelledby="result-title">
      <h2 id="result-title" ref={title} tabIndex={-1}>Game over</h2>
      {told && (
        <>
          <p className="lesson">{told.lesson}</p>
          {ownKey && <p>Played with your own key, so this game is not ranked.</p>}
          {BUYERS.map((b) => (
            <p key={b}><strong>{NAMES[b]}:</strong> {told.sides[b]}</p>
          ))}
          {!ownKey && (result.naive.deal || result.guarded.deal) && <Nickname nickname={state.nickname} onSave={onNickname} claim={claim} />}
          <Share told={told} />
        </>
      )}
      {!told && !resultFailed && <p role="status">Getting the result from the server…</p>}
      {resultFailed && (
        <p role="alert">
          The server did not send the result.{' '}
          <button type="button" className="small" onClick={onRetry}>Try again</button>
        </p>
      )}
      <button type="button" className="big" onClick={onNewGame}>Sell another phone</button>
    </section>
  );
}
