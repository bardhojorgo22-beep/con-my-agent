// "Claim this name": the optional sign-in, at the end of a game and at the leaderboard.
// Not rendered at all while the server has no sign-in.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

function Stored() {
  return (
    <details>
      <summary>What is stored?</summary>
      <p>
        Two things: the name, and a hash (a one-way code) of your WorkOS account number. We do not store an email address, a real name
        or a sign-in token. WorkOS runs the sign-in and keeps your account there. While you are away to sign in, this browser tab
        remembers the game you want to name.
      </p>
      <p>
        One name per account. A claim starts from now: games already on the board under that name stay as they are, whoever played
        them. You can release the name, which deletes the record.
      </p>
    </details>
  );
}

/**
 * place     'game' (the finished game) or 'board'
 * typed     the name in the nickname box, or the name the game already has
 * canUse    whether the claimed name can still be put on the finished game
 * playing   a game is going on, which leaving the page would end
 */
export default function Claim({ account, clientId, place, typed = '', canUse = false, playing = false }) {
  const { signedIn, name, busy, message, place: active, returned } = useSyncExternalStore(account.subscribe, account.getState);
  const [own, setOwn] = useState('');
  const [sure, setSure] = useState(false);
  const box = useRef(null);
  const here = active === place;

  // Back from the sign-in page, without a game to show.
  useEffect(() => {
    if (returned && here && place === 'board') box.current.scrollIntoView({ block: 'center' });
  }, []);

  // A pressed button that is gone takes the focus with it.
  useEffect(() => {
    if (here && (!document.activeElement || document.activeElement === document.body)) box.current.focus({ preventScroll: true });
  }, [signedIn, name]);

  const button = (label, onClick) => (
    <button type="button" aria-disabled={busy} onClick={() => !busy && onClick()}>{label}</button>
  );

  return (
    <div className="claim" ref={box} tabIndex={-1} role="group" aria-label="Claimed name">
      {!signedIn && playing && <p>To claim a name, finish your game first: signing in leaves this page.</p>}
      {!signedIn && !playing && (
        button(place === 'game' ? 'Claim this name (optional, sign in with WorkOS)' : 'Claim a name (optional, sign in with WorkOS)', () =>
          account.signIn(clientId, place, typed))
      )}
      {signedIn && name && (
        <>
          <p>Your claimed name: <strong><bdi>{name}</bdi></strong></p>
          <div className="row">
            {canUse && button('Use it for this game', () => account.use(place))}
            {!sure && button('Release it', () => setSure(true))}
            {sure && button('Yes, release it', () => {
              setSure(false);
              void account.release(place);
            })}
            {sure && button('Keep it', () => setSure(false))}
          </div>
        </>
      )}
      {signedIn && !name && place === 'game' && (typed.trim() ? button('Claim this name', () => account.claim(place, typed)) : <p>Type a name above to claim it.</p>)}
      {signedIn && !name && place === 'board' && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (own.trim() && !busy) void account.claim(place, own);
          }}
        >
          <label htmlFor="claim-name">Name to claim. Make one up, it is public.</label>
          <div>
            <input id="claim-name" value={own} maxLength={20} autoComplete="off" spellCheck={false} onChange={(e) => setOwn(e.target.value)} />
            <button type="submit" aria-disabled={busy}>Claim</button>
          </div>
        </form>
      )}
      {signedIn && button('Sign out', () => account.signOut(place))}
      <p role="status">{here ? (busy ? 'One moment…' : message) : ''}</p>
      <Stored />
    </div>
  );
}
