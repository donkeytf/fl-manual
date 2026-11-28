import { beforeEach, describe, expect, it } from 'vitest';
import { initTermCards } from './term-card';

function setup() {
  document.body.innerHTML = `
    <p>
      <span class="term" data-term>
        <a class="term-link" href="/reference/glossary/#ratio" aria-describedby="t1">ratio</a>
        <span class="term-card" role="tooltip" id="t1" hidden>How much the level is turned down.</span>
      </span>
      <span class="term" data-term>
        <a class="term-link" href="/reference/glossary/#knee" aria-describedby="t2">knee</a>
        <span class="term-card" role="tooltip" id="t2" hidden>Soft or hard onset.</span>
      </span>
    </p>`;
  initTermCards(document);
  const links = [...document.querySelectorAll<HTMLElement>('.term-link')];
  const cards = [...document.querySelectorAll<HTMLElement>('.term-card')];
  return { links, cards, wrappers: [...document.querySelectorAll('.term')] };
}

describe('term hover card', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('is hidden by default', () => {
    const { cards } = setup();
    expect(cards[0].hidden).toBe(true);
  });

  it('shows the definition on hover and hides on leave', () => {
    const { cards, wrappers } = setup();
    wrappers[0].dispatchEvent(new MouseEvent('mouseenter'));
    expect(cards[0].hidden).toBe(false);
    expect(cards[0].textContent).toContain('How much the level');
    wrappers[0].dispatchEvent(new MouseEvent('mouseleave'));
    expect(cards[0].hidden).toBe(true);
  });

  it('shows the definition on keyboard focus and hides on blur', () => {
    const { links, cards } = setup();
    links[1].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(cards[1].hidden).toBe(false);
    links[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(cards[1].hidden).toBe(true);
  });

  it('Escape closes the open card', () => {
    const { links, cards } = setup();
    links[0].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(cards[0].hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(cards[0].hidden).toBe(true);
  });

  it('only one card is open at a time', () => {
    const { links, cards } = setup();
    links[0].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    links[1].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(cards[0].hidden).toBe(true);
    expect(cards[1].hidden).toBe(false);
  });

  it('first touch tap opens the card instead of navigating; second tap follows the link', () => {
    const { links, cards } = setup();
    const down = () =>
      links[0].dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerType: 'touch',
          bubbles: true,
        }),
      );
    down();
    const first = new MouseEvent('click', { bubbles: true, cancelable: true });
    links[0].dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(cards[0].hidden).toBe(false);
    down();
    const second = new MouseEvent('click', { bubbles: true, cancelable: true });
    links[0].dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
  });

  it('a mouse click is never intercepted', () => {
    const { links } = setup();
    links[0].dispatchEvent(
      new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true }),
    );
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    links[0].dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('tapping elsewhere closes the card', () => {
    const { links, cards } = setup();
    links[0].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    expect(cards[0].hidden).toBe(true);
  });
});
