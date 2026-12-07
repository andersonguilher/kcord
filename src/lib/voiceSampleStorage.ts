// Keeps the speech collected for a pending voice sample on the member's own
// device, so closing or reloading the app does not throw it away. Entries belong
// to one account and are removed once the sample is sent or consent withdrawn.
// Storage is a convenience: where it fails, the sample just lives in memory.

const DATABASE = "kafcord-voice-sample";
const STORE = "phrases";

type StoredPhrase = { owner: string; sampleRate: number; samples: Float32Array };

export type StoredVoiceSample = { sampleRate: number; phrases: Float32Array[] };

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { autoIncrement: true }).createIndex("owner", "owner");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

/** Runs `work` in one transaction and resolves with its result once committed. */
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => () => T): Promise<T | null> {
  try {
    const database = await open();
    if (!database) return null;
    return await new Promise<T | null>((resolve) => {
      const transaction = database.transaction(STORE, mode);
      const result = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => {
        database.close();
        resolve(result());
      };
      transaction.onabort = () => {
        database.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

/** The member's phrases in the order they were spoken, or null when there are none. */
export async function loadVoicePhrases(owner: string): Promise<StoredVoiceSample | null> {
  const stored = await transact("readonly", (store) => {
    const request = store.index("owner").getAll(owner);
    return () => request.result as StoredPhrase[];
  });
  if (!stored?.length) return null;
  // Phrases at different rates cannot share one file; the newest rate wins.
  const sampleRate = stored[stored.length - 1].sampleRate;
  return { sampleRate, phrases: stored.filter((phrase) => phrase.sampleRate === sampleRate).map((phrase) => phrase.samples) };
}

export async function saveVoicePhrase(owner: string, sampleRate: number, samples: Float32Array): Promise<void> {
  await transact("readwrite", (store) => {
    store.add({ owner, sampleRate, samples } satisfies StoredPhrase);
    return () => undefined;
  });
}

export async function clearVoicePhrases(owner: string): Promise<void> {
  await transact("readwrite", (store) => {
    const request = store.index("owner").openKeyCursor(IDBKeyRange.only(owner));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
    return () => undefined;
  });
}
