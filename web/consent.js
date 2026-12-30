// Asks before the page contacts another website. Resolves to true only on "Yes".
const make = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });

export function askConsent({ origin, purpose, url }, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    const dialog = make('dialog', '', 'deal-paper');
    const heading = make('h2', 'Contact another website?');
    heading.id = 'consent-title';
    // Focus starts on an element that Enter cannot activate.
    heading.tabIndex = -1;
    heading.autofocus = true;
    dialog.setAttribute('aria-labelledby', heading.id);

    const details = make('details', '');
    details.append(make('summary', 'Details'), make('pre', url ?? origin));
    const yes = make('button', 'Yes, contact it');
    const no = make('button', 'No');
    yes.type = no.type = 'button';

    const finish = (answer) => {
      signal?.removeEventListener('abort', refuse);
      dialog.close();
      dialog.remove();
      resolve(answer);
    };
    const refuse = () => finish(false);
    yes.onclick = () => finish(true);
    no.onclick = refuse;
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      refuse();
    });
    signal?.addEventListener('abort', refuse, { once: true });

    dialog.append(heading, make('p', origin, 'origin'), make('p', `Why: ${purpose}`), details, yes, no);
    document.body.append(dialog);
    dialog.showModal();
  });
}
