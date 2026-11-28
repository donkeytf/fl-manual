// Client logic for <Term> hover cards. Cards are shown on hover and keyboard focus, closed by
// Escape or a tap outside; on touch the first tap opens the card and the second follows the link.
export function initTermCards(root: Document | HTMLElement = document): void {
  const doc = (root.ownerDocument ?? root) as Document;
  const terms = Array.from(root.querySelectorAll<HTMLElement>('[data-term]'));
  let open: HTMLElement | null = null;
  // Touch taps emit compatibility mouse/focus events before `click`; ignore those so the first
  // tap opens the card (via click) rather than the card opening and the link navigating at once.
  let lastPointer = 'mouse';

  const cardOf = (t: HTMLElement) => t.querySelector<HTMLElement>('.term-card');

  function show(t: HTMLElement) {
    if (open && open !== t) hide(open);
    const card = cardOf(t);
    if (card) card.hidden = false;
    open = t;
  }
  function hide(t: HTMLElement) {
    const card = cardOf(t);
    if (card) card.hidden = true;
    if (open === t) open = null;
  }
  const touching = () => lastPointer === 'touch';

  for (const t of terms) {
    t.addEventListener('mouseenter', () => {
      if (!touching()) show(t);
    });
    t.addEventListener('mouseleave', () => {
      if (!touching()) hide(t);
    });
    t.addEventListener('focusin', () => {
      if (!touching()) show(t);
    });
    t.addEventListener('focusout', () => hide(t));
    t.addEventListener('pointerdown', (e) => {
      lastPointer = (e as PointerEvent).pointerType || 'mouse';
    });
    t.addEventListener('click', (e) => {
      const card = cardOf(t);
      if (touching() && card?.hidden) {
        e.preventDefault();
        show(t);
      }
    });
  }

  doc.addEventListener('keydown', (e) => {
    lastPointer = 'keyboard';
    if (e.key === 'Escape' && open) hide(open);
  });
  doc.addEventListener('pointerdown', (e) => {
    if (open && !open.contains(e.target as Node)) hide(open);
  });
}
