import {
  ELEMENTS_CHECK_LIST,
  validateAndNormalizeGameState
} from './saveValidator';
import type { GameState } from '../sim/types';

export { ELEMENTS_CHECK_LIST, validateAndNormalizeGameState };

export const SAVE_DB_NAME = 'pranbhoomi_db';
export const SAVE_DB_VERSION = 1;
export const SAVE_STORE_NAME = 'saves';
export const PRIMARY_SAVE_KEY = 'slot_primary';

function openSaveDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment'));
      return;
    }

    const request = indexedDB.open(SAVE_DB_NAME, SAVE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SAVE_STORE_NAME)) {
        db.createObjectStore(SAVE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open IndexedDB pranbhoomi_db'));
  });
}

export async function saveGame(
  state: GameState,
  slotKey: string = PRIMARY_SAVE_KEY
): Promise<void> {
  const validated = validateAndNormalizeGameState(state);
  const payload: GameState = {
    ...validated,
    saveVersion: 1,
    updatedAt: Date.now()
  };

  const db = await openSaveDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAVE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SAVE_STORE_NAME);
      store.put(payload, slotKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed writing save to IndexedDB'));
      tx.onabort = () =>
        reject(tx.error ?? new Error('IndexedDB save transaction aborted'));
    });
  } finally {
    db.close();
  }
}

export async function loadGame(
  slotKey: string = PRIMARY_SAVE_KEY
): Promise<GameState | null> {
  const db = await openSaveDatabase();
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(SAVE_STORE_NAME, 'readonly');
      const store = tx.objectStore(SAVE_STORE_NAME);
      const req = store.get(slotKey);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () =>
        reject(req.error ?? new Error('Failed reading save from IndexedDB'));
    });

    if (raw === null || raw === undefined) {
      return null;
    }

    return validateAndNormalizeGameState(raw);
  } finally {
    db.close();
  }
}

export async function clearSave(
  slotKey: string = PRIMARY_SAVE_KEY
): Promise<void> {
  const db = await openSaveDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAVE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SAVE_STORE_NAME);
      store.delete(slotKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed deleting save from IndexedDB'));
    });
  } finally {
    db.close();
  }
}

export function exportSaveJson(state: GameState): string {
  const validated = validateAndNormalizeGameState(state);
  return JSON.stringify(validated, null, 2);
}

export function importSaveJson(jsonText: string): GameState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(
      `Invalid save JSON syntax: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return validateAndNormalizeGameState(parsed);
}
