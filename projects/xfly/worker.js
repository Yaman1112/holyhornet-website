/* X-Fly engine worker: loads Pyodide, writes the Python engine into its file system
   and answers {id, cmd, args} requests with {id, ok, result | error}. */
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.29.0/full/';
let py = null;
let bridge = null;

function progress(text) { postMessage({ progress: text }); }

async function boot() {
  progress('Loading the Python runtime');
  importScripts(PYODIDE + 'pyodide.js');
  py = await loadPyodide({ indexURL: PYODIDE });
  progress('Loading NumPy');
  await py.loadPackage('numpy');
  progress('Loading the X-Fly engine');
  const manifest = await (await fetch('engine/manifest.json', { cache: 'no-cache' })).json();
  for (const path of manifest.files) {
    const res = await fetch('engine/' + path, { cache: 'no-cache' });
    if (!res.ok) throw new Error('engine file missing: ' + path);
    const parts = ('/engine/' + path).split('/');
    parts.pop();
    let dir = '';
    for (const part of parts) {
      if (!part) continue;
      dir += '/' + part;
      try { py.FS.mkdir(dir); } catch (e) { /* exists */ }
    }
    py.FS.writeFile('/engine/' + path, new Uint8Array(await res.arrayBuffer()));
  }
  py.runPython("import sys\nsys.path.insert(0, '/engine')");
  bridge = py.pyimport('bridge');
  return manifest;
}

const ready = boot();

onmessage = async (ev) => {
  const { id, cmd, args } = ev.data;
  try {
    const manifest = await ready;
    let result;
    if (cmd === 'init') result = { manifest, meta: JSON.parse(bridge.meta()), trim: JSON.parse(bridge.trim()) };
    else if (cmd === 'run') result = JSON.parse(bridge.run(args.key, args.notch));
    else throw new Error('unknown command: ' + cmd);
    postMessage({ id, ok: true, result });
  } catch (err) {
    postMessage({ id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
