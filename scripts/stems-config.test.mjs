// The real stems config and the committed manifest: the owner confirmed on 2026-11-28 that the
// vocal stems are 8 bars, so no stem may be flagged as having an unconfirmed bar count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8'),
  );
const config = read('./stems.config.json');
const manifest = read('../public/audio/manifest.json');

test('stems.config.json: no stem is flagged barsConfirmed: false', () => {
  const unconfirmed = config.stems.filter((s) => s.barsConfirmed === false);
  assert.deepEqual(
    unconfirmed.map((s) => s.id),
    [],
  );
});

test('stems.config.json: the vocal stems are 8 bars, explicitly confirmed', () => {
  const vocals = config.stems.filter((s) => s.id.startsWith('vocals_'));
  assert.equal(vocals.length, 4);
  for (const s of vocals) {
    assert.equal(s.bars, 8, s.id);
    assert.equal(s.barsConfirmed, true, s.id);
  }
});

test('public/audio/manifest.json: every stem is bar-confirmed and the vocals are 8 bars', () => {
  for (const s of manifest.stems) {
    assert.equal(s.barsConfirmed, true, s.id);
  }
  const vocals = manifest.stems.filter((s) => s.id.startsWith('vocals_'));
  assert.equal(vocals.length, 4);
  for (const s of vocals) assert.equal(s.bars, 8, s.id);
});
