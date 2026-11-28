import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import {
  DEFAULT_BASE_NOTE,
  KEY_CODE_OFFSETS,
  isBlackKey,
  isPlayableKeyEvent,
  keyboardKeys,
  noteForCode,
  noteName,
  shiftBase,
} from './keyboard-map';
import { Keyboard } from './Keyboard';
import { CONTROL_IDS, SECTIONS, SECTION_IDS } from './sections';
import { SynthDemo } from './SynthDemo';
import { createSynthSession } from './synth-session';
import { createAudioEngine } from '../../audio/engine';
import { MockWorkletNode } from '../../audio/test-support/mock-audio-context';
import {
  SynthMockContext,
  type MockOscillator,
} from '../../audio/synth-mock-context';

afterEach(() => cleanup());

describe('keyboard map', () => {
  it('maps the home row like a piano: A = C, W = C#, ... K = the next C', () => {
    expect(noteForCode('KeyA', 48)).toBe(48);
    expect(noteForCode('KeyW', 48)).toBe(49);
    expect(noteForCode('KeyH', 48)).toBe(57);
    expect(noteForCode('KeyK', 48)).toBe(60);
    expect(noteForCode('Semicolon', 48)).toBe(64);
    expect(noteForCode('KeyQ', 48)).toBeNull();
    expect(Object.values(KEY_CODE_OFFSETS).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 17 }, (_, i) => i),
    );
  });

  it('names notes and finds black keys', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(69)).toBe('A4');
    expect(noteName(61)).toBe('C#4');
    expect(isBlackKey(61)).toBe(true);
    expect(isBlackKey(64)).toBe(false);
    const keys = keyboardKeys(48, 72);
    expect(keys.length).toBe(25);
    expect(keys.filter((k) => !k.black).length).toBe(15);
  });

  it('ignores modified keys so browser and page shortcuts still work', () => {
    expect(
      isPlayableKeyEvent({ ctrlKey: false, metaKey: false, altKey: false }),
    ).toBe(true);
    expect(
      isPlayableKeyEvent({ ctrlKey: true, metaKey: false, altKey: false }),
    ).toBe(false);
    expect(
      isPlayableKeyEvent({ ctrlKey: false, metaKey: true, altKey: false }),
    ).toBe(false);
    expect(
      isPlayableKeyEvent({ ctrlKey: false, metaKey: false, altKey: true }),
    ).toBe(false);
  });

  it('octave shift stays in range', () => {
    expect(shiftBase(DEFAULT_BASE_NOTE, 1)).toBe(DEFAULT_BASE_NOTE + 12);
    expect(shiftBase(24, -1)).toBe(24);
    expect(shiftBase(96, 1)).toBe(96);
  });
});

function renderKeyboard() {
  const on = vi.fn();
  const off = vi.fn();
  render(<Keyboard onNoteOn={on} onNoteOff={off} activeNotes={new Set()} />);
  const kb = screen.getByRole('group', { name: /keyboard/i });
  return { on, off, kb };
}

describe('Keyboard', () => {
  it('plays computer keys only while it has focus', () => {
    const { on, off, kb } = renderKeyboard();
    fireEvent.keyDown(document.body, { code: 'KeyA', key: 'a' });
    expect(on).not.toHaveBeenCalled();
    kb.focus();
    fireEvent.keyDown(kb, { code: 'KeyA', key: 'a' });
    expect(on).toHaveBeenCalledWith(DEFAULT_BASE_NOTE);
    fireEvent.keyDown(kb, { code: 'KeyA', key: 'a', repeat: true });
    expect(on).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(kb, { code: 'KeyA', key: 'a' });
    expect(off).toHaveBeenCalledWith(DEFAULT_BASE_NOTE);
  });

  it('leaves modified keys, Tab and unmapped keys alone', () => {
    const { on, kb } = renderKeyboard();
    const ctrlA = new KeyboardEvent('keydown', {
      code: 'KeyA',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    kb.dispatchEvent(ctrlA);
    expect(on).not.toHaveBeenCalled();
    expect(ctrlA.defaultPrevented).toBe(false);
    const tab = new KeyboardEvent('keydown', {
      code: 'Tab',
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    kb.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    const a = new KeyboardEvent('keydown', {
      code: 'KeyA',
      key: 'a',
      bubbles: true,
      cancelable: true,
    });
    kb.dispatchEvent(a);
    expect(a.defaultPrevented).toBe(true);
  });

  it('releases held notes on blur and on Escape', () => {
    const { off, kb } = renderKeyboard();
    kb.focus();
    fireEvent.keyDown(kb, { code: 'KeyA' });
    fireEvent.keyDown(kb, { code: 'KeyD' });
    fireEvent.blur(kb);
    expect(off.mock.calls.map((c) => c[0]).sort()).toEqual([
      DEFAULT_BASE_NOTE,
      DEFAULT_BASE_NOTE + 4,
    ]);
    off.mockClear();
    kb.focus();
    fireEvent.keyDown(kb, { code: 'KeyS' });
    fireEvent.keyDown(kb, { code: 'Escape', key: 'Escape' });
    expect(off).toHaveBeenCalledWith(DEFAULT_BASE_NOTE + 2);
  });

  it('Z / X shift the octave; a note held across the shift is released correctly', () => {
    const { on, off, kb } = renderKeyboard();
    kb.focus();
    fireEvent.keyDown(kb, { code: 'KeyA' });
    fireEvent.keyDown(kb, { code: 'KeyX' });
    fireEvent.keyUp(kb, { code: 'KeyA' });
    expect(off).toHaveBeenCalledWith(DEFAULT_BASE_NOTE);
    fireEvent.keyDown(kb, { code: 'KeyA' });
    expect(on).toHaveBeenLastCalledWith(DEFAULT_BASE_NOTE + 12);
  });

  it('plays on-screen keys with the pointer', () => {
    const { on, off, kb } = renderKeyboard();
    const key = kb.querySelector(`[data-note="${DEFAULT_BASE_NOTE + 7}"]`)!;
    fireEvent.pointerDown(key, { pointerId: 1, button: 0 });
    expect(on).toHaveBeenCalledWith(DEFAULT_BASE_NOTE + 7);
    fireEvent.pointerUp(key, { pointerId: 1 });
    expect(off).toHaveBeenCalledWith(DEFAULT_BASE_NOTE + 7);
  });
});

describe('sections', () => {
  it('every lesson section has a config, and the playground has every control', () => {
    expect(SECTION_IDS).toEqual([
      'oscillators',
      'pitch',
      'unison',
      'wavetables',
      'filter',
      'envelopes',
      'lfo',
      'playground',
    ]);
    for (const id of SECTION_IDS)
      expect(SECTIONS[id].controls.length).toBeGreaterThan(0);
    expect([...SECTIONS.playground.controls].sort()).toEqual(
      [...CONTROL_IDS].sort(),
    );
  });
});

describe('SynthDemo', () => {
  it.each(SECTION_IDS)('renders the %s demo without starting audio', (id) => {
    const AC = vi.fn();
    vi.stubGlobal('AudioContext', AC);
    render(<SynthDemo section={id} />);
    expect(screen.getByRole('group', { name: /keyboard/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /start audio/i })).toBeTruthy();
    expect(screen.getByText(/master volume/i)).toBeTruthy();
    expect(AC).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('synth session', () => {
  function makeSession(gesture: () => boolean) {
    return createSynthSession(() =>
      createAudioEngine({
        limiterModuleUrl: '/limiter.js',
        AudioContextCtor: SynthMockContext as unknown as typeof AudioContext,
        AudioWorkletNodeCtor:
          MockWorkletNode as unknown as typeof AudioWorkletNode,
        hasUserActivation: gesture,
      }),
    );
  }

  it('refuses to start without a user gesture and reports it', async () => {
    const s = makeSession(() => false);
    expect(await s.claim('a', {})).toBeNull();
    expect(s.snapshot.status).toBe('error');
    expect(s.snapshot.error).toMatch(/gesture/i);
  });

  it('starts on a gesture, attaches the synth and hands it between demos', async () => {
    const s = makeSession(() => true);
    const synth = await s.claim('a', { unisonVoices: 1 });
    expect(synth).not.toBeNull();
    expect(s.snapshot).toMatchObject({ status: 'on', owner: 'a' });
    await s.noteOn('a', { unisonVoices: 1 }, 60);
    expect(synth!.activeNotes).toEqual([60]);
    await s.claim('b', { unisonVoices: 1 });
    expect(synth!.activeNotes).toEqual([]); // the new owner starts from silence
    expect(s.snapshot.owner).toBe('b');
    s.setMasterDb(-20);
    expect(s.snapshot.masterDb).toBe(-20);
    await s.close();
  });

  it('a note released before audio is ready is not left hanging', async () => {
    const s = makeSession(() => true);
    const pending = s.noteOn('a', {}, 62);
    s.noteOff('a', 62);
    await pending;
    expect(s.synth?.activeNotes).toEqual([]);
    const ctx = s.engine.context as unknown as SynthMockContext;
    const voiceOscs = ctx.nodes.filter(
      (n) =>
        n.kind === 'oscillator' && (n as MockOscillator).frequency.value > 30,
    );
    expect(voiceOscs.length).toBe(0);
    await s.close();
  });
});
