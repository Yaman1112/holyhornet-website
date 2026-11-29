// Small DOM helpers shared by the shell (no framework: the site itself is plain HTML, CSS and JS).

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

let toastBox = null;
export function toast(message, kind = '') {
  if (!toastBox) {
    toastBox = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastBox);
  }
  const item = h('div', { class: kind, text: message });
  toastBox.append(item);
  setTimeout(() => item.remove(), kind === 'bad' ? 9000 : 4000);
}

export function download(filename, text, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function pickFile(accept) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, hidden: true });
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      input.remove();
      resolve(f ? { name: f.name, text: await f.text() } : null);
    });
    document.body.append(input);
    input.click();
  });
}

/** Modal built on <dialog>. Resolves with the value passed to close(), or null when dismissed. */
export function dialog(title, body, actions) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dlg' });
    const close = (v) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.append(h('h3', { text: title }), body, h('div', { class: 'acts' }, actions(close)));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

export function promptText(title, label, value = '') {
  const input = h('input', { class: 'inp', value, style: { width: '100%' }, 'aria-label': label });
  const body = h('div', { class: 'fld' }, h('label', {}, label), input);
  return dialog(title, body, (close) => {
    input.addEventListener('keydown', (e) => e.key === 'Enter' && input.value.trim() && close(input.value.trim()));
    return [h('button', { class: 'btn', onclick: () => close(null), text: 'Cancel' }), h('button', { class: 'btn main', onclick: () => input.value.trim() && close(input.value.trim()), text: 'Save' })];
  });
}

export function confirmBox(title, message, okLabel = 'Confirm') {
  return dialog(title, h('p', { class: 'note', text: message }), (close) => [
    h('button', { class: 'btn', onclick: () => close(false), text: 'Cancel' }),
    h('button', { class: 'btn main', onclick: () => close(true), text: okLabel })
  ]);
}

export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function fmtNum(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toFixed(digits);
}

export function fmtTime(t) {
  if (!Number.isFinite(t)) return '—';
  if (t >= 3600) { // long time bases (for example a simulated operational day) read as h:mm:ss
    const hh = Math.floor(t / 3600);
    const mm = Math.floor((t - hh * 3600) / 60);
    const ss = Math.floor(t - hh * 3600 - mm * 60);
    return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}
