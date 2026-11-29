// IndexedDB key-value backend for scenarios and run records (runs are too large for localStorage).
// Same async interface as core/scenario.js MemoryBackend. Data stays in the visitor's browser.

export class IdbBackend {
  constructor(name = 'hh-sim-platform', store = 'kv') {
    this.name = name;
    this.store = store;
    this.db = null;
  }

  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(this.store);
      req.onsuccess = () => {
        this.db = req.result;
        resolve(this.db);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async _tx(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, mode);
      const req = fn(tx.objectStore(this.store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
    });
  }

  async get(key) {
    const v = await this._tx('readonly', (s) => s.get(key));
    return v === undefined ? null : v;
  }

  set(key, value) {
    return this._tx('readwrite', (s) => s.put(value, key));
  }

  delete(key) {
    return this._tx('readwrite', (s) => s.delete(key));
  }

  async keys(prefix = '') {
    const range = prefix ? IDBKeyRange.bound(prefix, prefix + '￿') : undefined;
    return this._tx('readonly', (s) => s.getAllKeys(range));
  }
}
