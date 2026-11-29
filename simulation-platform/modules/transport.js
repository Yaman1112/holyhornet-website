// Transports to the existing engines. Every published simulator already ships its Python engine as
// a Pyodide web worker under /projects/<slug>/; the platform starts that same worker (same origin,
// same membership gate) and speaks the protocol the worker already has. No engine is copied.

/** Start an engine worker and wait for its "ready" message, relaying its status lines. */
export function startWorker(url, { onStatus, readyType = 'ready', initMessage = { type: 'init' }, timeoutMs = 180000, WorkerCtor } = {}) {
  const Ctor = WorkerCtor || globalThis.Worker;
  if (!Ctor) throw new Error('Web Workers are not available in this environment');
  const worker = new Ctor(url);
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The simulation engine did not start within ' + timeoutMs / 1000 + ' s')), timeoutMs);
    const onMsg = (ev) => {
      const m = typeof ev.data === 'string' ? safeParse(ev.data) : ev.data;
      if (!m) return;
      if (m.type === 'status' && onStatus) onStatus(m.text || '');
      else if (m.type === readyType) {
        clearTimeout(timer);
        worker.removeEventListener('message', onMsg);
        resolve(m);
      } else if (m.type === 'error' || m.type === 'fatal') {
        clearTimeout(timer);
        worker.removeEventListener('message', onMsg);
        reject(new Error(m.text || m.error || 'The simulation engine failed to start'));
      }
    };
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', (e) => {
      clearTimeout(timer);
      reject(new Error('The simulation engine could not be loaded: ' + (e.message || url)));
    });
  });
  if (initMessage) worker.postMessage(initMessage);
  return { worker, ready };
}

export function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/** HTTP-shaped request/response over postMessage ({type:"req"} -> {type:"res"}), as most engines use. */
export class RequestClient {
  constructor(worker) {
    this.worker = worker;
    this.pending = new Map();
    this.nextId = 1;
    this.onStream = null;
    this.onError = null;
    worker.addEventListener('message', (ev) => {
      const m = ev.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'res' || (m.type === 'error' && m.id !== undefined)) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.type === 'error') p.reject(new Error(m.text));
        else p.resolve(m);
      } else if (m.type === 'error') {
        if (this.onError) this.onError(new Error(m.text));
      } else if (this.onStream) this.onStream(m);
    });
  }

  /** Resolves with the parsed JSON body; rejects with the engine's own error detail on status >= 400. */
  async request(method, path, body) {
    const id = this.nextId++;
    const res = await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'req', id, method, path, body: body === undefined ? null : JSON.stringify(body) });
    });
    const isJson = !res.contentType || /json/.test(res.contentType);
    const data = isJson && typeof res.body === 'string' ? safeParse(res.body) : res.body;
    if (res.status >= 400) {
      const detail = data && data.detail ? (typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)) : 'HTTP ' + res.status;
      const err = new Error(detail);
      err.status = res.status;
      throw err;
    }
    return data;
  }
}

/**
 * Request/response for the engines whose worker carries bodies as ArrayBuffers and passes request
 * headers through to the real ASGI app (AOM-DIS, INTEGRA, QuadLab, FMS, AEROS OPS). Responses are
 * returned whole so the caller can read headers (for example a session cookie) as well as JSON.
 */
export class BinaryRequestClient {
  constructor(worker) {
    this.worker = worker;
    this.pending = new Map();
    this.nextId = 1;
    this.headers = {}; // sent with every request (for example authorization)
    this.onError = null;
    worker.addEventListener('message', (ev) => {
      const m = ev.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'res' || (m.type === 'error' && m.id !== undefined)) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.type === 'error') p.reject(new Error(m.text));
        else p.resolve(m);
      } else if (m.type === 'error' && this.onError) this.onError(new Error(m.text));
    });
  }

  /** Resolves with {status, headers, data}; rejects with the engine's detail on status >= 400. */
  async request(method, path, body, extraHeaders = {}) {
    const id = this.nextId++;
    const headers = { ...this.headers, ...extraHeaders };
    let buf = null;
    if (body !== undefined && body !== null) {
      headers['content-type'] = 'application/json';
      buf = new TextEncoder().encode(JSON.stringify(body)).buffer;
    }
    const res = await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'req', id, method, path, headers, body: buf }, buf ? [buf] : []);
    });
    const text = typeof res.body === 'string' ? res.body : res.body ? new TextDecoder().decode(res.body) : '';
    const data = text ? safeParse(text) : null;
    if (res.status >= 400) {
      const d = data && data.detail;
      const detail = typeof d === 'string' ? d : d ? JSON.stringify(d) : 'HTTP ' + res.status;
      const err = new Error(detail);
      err.status = res.status;
      throw err;
    }
    // engines return headers either as an object or as a list of [name, value] pairs (repeatable, e.g. set-cookie)
    const pairs = (Array.isArray(res.headers) ? res.headers : Object.entries(res.headers || {})).map(([k, v]) => [String(k).toLowerCase(), String(v)]);
    return { status: res.status, headers: pairs, header: (name) => pairs.filter(([k]) => k === name.toLowerCase()).map(([, v]) => v), data: data === null && text ? text : data };
  }
}

/** Roll, pitch, yaw (rad) from a scalar-first unit quaternion [w,x,y,z] (body to world, z up or down as the engine defines). */
export function eulerFromQuat([w, x, y, z]) {
  const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const s = Math.max(-1, Math.min(1, 2 * (w * y - z * x)));
  const pitch = Math.asin(s);
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  return { roll, pitch, yaw };
}

export const DEG = 180 / Math.PI;
