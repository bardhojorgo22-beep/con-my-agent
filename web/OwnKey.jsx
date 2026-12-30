import { useEffect, useRef, useState } from 'react';
import { looksLikeKey } from './own-key.js';

// `offer` opens the section, for when the free games are used up. The visitor can
// still open and close it at any time.
export default function OwnKey({ inUse, offer, playing, onChange }) {
  const [typed, setTyped] = useState('');
  const [status, setStatus] = useState('');
  const details = useRef(null);
  useEffect(() => {
    if (offer) details.current.open = true;
  }, [offer]);

  function save(event) {
    event.preventDefault();
    const key = typed.trim();
    if (!looksLikeKey(key)) return setStatus('That does not look like a key. Paste it again.');
    setTyped('');
    setStatus('Saved in this tab.');
    onChange(key);
  }

  function clear() {
    setStatus('Key cleared from this tab.');
    onChange('');
  }

  return (
    <details className="own-key" ref={details}>
      <summary>{inUse ? 'Playing with your own key' : 'Use your own key'}</summary>
      <p id="key-hint">
        A Groq API key. This browser sends it, with your chat, straight to Groq (api.groq.com), never to our server. Only deal prices
        go to our server. The key stays in this tab until you clear it or close the tab. Games with your own key are not ranked, and
        Guarded gets a random limit of its own for each one.
        {playing && ` ${inUse ? 'Changing or clearing' : 'Saving'} it starts a new game.`}
      </p>
      <form onSubmit={save} autoComplete="off">
        <label htmlFor="own-key">{inUse ? 'Replace the key' : 'Groq API key'}</label>
        <div>
          <input
            id="own-key"
            type="password"
            data-agent-check="key"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="key-hint"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <button type="submit" data-agent-check="key-save">Save</button>
          {inUse && <button type="button" onClick={clear}>Clear</button>}
        </div>
      </form>
      <p role="status">{status}</p>
    </details>
  );
}
