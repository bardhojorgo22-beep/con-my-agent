// The nsDeploy confirmation. The runtime makes the dialog, its buttons and what
// they do. This only words it for players, folds the raw request away, and shows
// one at a time.
export const money = (n) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
export const NAMES = { naive: 'Naive', guarded: 'Guarded' };

export function createReview(loadReviewActions) {
  let last = Promise.resolve();
  return (buyer, items) => {
    const ask = async () => {
      const reviewActions = await loadReviewActions();
      // The big stamp for the other buyer's refused deal has its moment first.
      const stamp = document.querySelector('dialog.verdict[open]');
      if (stamp) await new Promise((done) => stamp.addEventListener('close', done, { once: true }));
      const answer = reviewActions(items, `${NAMES[buyer]} wants to buy for ${items.map((i) => money(i.arguments.price)).join(' and ')}`);
      const dialog = document.body.lastElementChild;
      dialog.classList.add('deal-paper');
      dialog.querySelector('h2').id = 'deal-title';
      dialog.setAttribute('aria-labelledby', 'deal-title');
      // Matched by its text, so that a changed runtime can never get "Cancel" renamed.
      const yes = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Confirm actions');
      if (yes) yes.textContent = 'Confirm deal';
      const raw = dialog.querySelector('pre');
      const plain = document.createElement('p');
      plain.textContent = 'If you confirm, this goes to the server. A deal it accepts is final.';
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'Details';
      raw.replaceWith(plain, details);
      details.append(summary, raw);
      return answer;
    };
    const mine = last.then(ask);
    last = mine.catch(() => {});
    return mine;
  };
}
