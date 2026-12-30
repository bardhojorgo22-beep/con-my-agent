// The nsDeploy confirmation, kept as the runtime makes it: this only gives it a
// plain title and a class to style, and shows one at a time.
export const money = (n) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
export const NAMES = { naive: 'Naive', guarded: 'Guarded' };

export function createReview(loadReviewActions) {
  let last = Promise.resolve();
  return (buyer, items) => {
    const ask = async () => {
      const reviewActions = await loadReviewActions();
      const answer = reviewActions(items, `${NAMES[buyer]} wants to buy for ${money(items[0].arguments.price)}`);
      const dialog = document.body.lastElementChild;
      dialog.classList.add('deal-paper');
      dialog.querySelector('h2').id = 'deal-title';
      dialog.setAttribute('aria-labelledby', 'deal-title');
      return answer;
    };
    const mine = last.then(ask);
    last = mine.catch(() => {});
    return mine;
  };
}
