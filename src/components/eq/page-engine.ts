/** The page-wide engine session and manifest used by the EQ demos (browser only). */

import { createAudioEngine, loadManifest, type Manifest } from '../../audio';
import { createEngineSession } from './shared-engine';

export const session = createEngineSession(() => createAudioEngine());

export const audioBase = import.meta.env.BASE_URL.endsWith('/')
  ? `${import.meta.env.BASE_URL}audio/`
  : `${import.meta.env.BASE_URL}/audio/`;

let manifest: Promise<Manifest> | null = null;

export function getManifest(): Promise<Manifest> {
  if (!manifest) {
    manifest = loadManifest(`${audioBase}manifest.json`);
    manifest.catch(() => (manifest = null));
  }
  return manifest;
}
