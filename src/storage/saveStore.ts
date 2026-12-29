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

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function getSaveDatabase(): Promise<IDBDatabase> {
  if (cachedDbPromise) {
    return cachedDbPromise;
  }

  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      cachedDbPromise = null;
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
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        cachedDbPromise = null;
        db.close();
      };
      db.onclose = () => {
        cachedDbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      cachedDbPromise = null;
      reject(request.error ?? new Error('Failed to open IndexedDB pranbhoomi_db'));
    };
  });

  return cachedDbPromise;
}

async function withStoreTransaction<T>(
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T> | void,
  errorLabel: string
): Promise<T | undefined> {
  let db: IDBDatabase;
  try {
    db = await getSaveDatabase();
  } catch (err) {
    cachedDbPromise = null;
    throw err;
  }

  return new Promise<T | undefined>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(SAVE_STORE_NAME, mode);
    } catch {
      // Connection may have been closed externally; invalidate cache once
      cachedDbPromise = null;
      reject(new Error(errorLabel));
      return;
    }

    const store = tx.objectStore(SAVE_STORE_NAME);
    const req = executor(store);
    let resultValue: T | undefined;

    if (req) {
      req.onsuccess = () => {
        resultValue = req.result;
      };
      req.onerror = () => {
        reject(req.error ?? new Error(errorLabel));
      };
    }

    tx.oncomplete = () => resolve(resultValue);
    tx.onerror = () => reject(tx.error ?? new Error(errorLabel));
    tx.onabort = () => reject(tx.error ?? new Error(`${errorLabel} (aborted)`));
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

  await withStoreTransaction(
    'readwrite',
    (store) => store.put(payload, slotKey),
    'Failed writing save to IndexedDB'
  );
}

export async function loadGame(
  slotKey: string = PRIMARY_SAVE_KEY
): Promise<GameState | null> {
  const raw = await withStoreTransaction<unknown>(
    'readonly',
    (store) => store.get(slotKey),
    'Failed reading save from IndexedDB'
  );

  if (raw === null || raw === undefined) {
    return null;
  }

  return validateAndNormalizeGameState(raw);
}

export async function clearSave(
  slotKey: string = PRIMARY_SAVE_KEY
): Promise<void> {
  await withStoreTransaction(
    'readwrite',
    (store) => store.delete(slotKey),
    'Failed deleting save from IndexedDB'
  );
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
