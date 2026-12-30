// Downloaded blocks, kept on the device still encoded. Separate database: the synced one is untouched.
const STORE = "res";
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("mc_qcache", 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export async function readSaved(key: string): Promise<ArrayBuffer | undefined> {
  try {
    const db = await open();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as ArrayBuffer | undefined);
      req.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined; // private mode: just use the network
  }
}

export async function save(key: string, value: ArrayBuffer): Promise<void> {
  try {
    const store = (await open()).transaction(STORE, "readwrite").objectStore(STORE);
    const count = store.count();
    count.onsuccess = () => {
      if (count.result > 500) store.clear(); // old revisions are never read again
      store.put(value, key);
    };
  } catch {
    /* storage unavailable */
  }
}
