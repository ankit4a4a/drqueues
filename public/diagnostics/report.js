(async () => {
  const box = document.querySelector('#details');
  const token = location.pathname.split('/').pop();
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls || ''; if (text !== undefined) n.textContent = text; return n; };
  const kv = (k, v) => { const d = el('div', 'kv'); d.append(el('span', '', k), el('b', '', v)); return d; };
  try {
    const r = await fetch(`/api/diagnostics/public/reports/${encodeURIComponent(token)}`);
    const d = await r.json();
    if (!r.ok) throw Error(d.error);
    box.replaceChildren();
    box.append(
      kv('Patient', d.patientName),
      kv('Report', d.testName),
      kv('File', d.fileName),
      kv('Link valid until', new Date(d.expiresAt).toLocaleDateString())
    );
    const bar = el('div', 'actions');
    const view = el('a', 'btn btn-lg', '👁 View');
    view.href = d.viewUrl; view.target = '_blank'; view.rel = 'noopener';
    const dl = el('a', 'btn-ghost btn-lg', '⬇ Download');
    dl.href = d.downloadUrl;
    dl.style.cssText = 'padding:15px 22px;font-size:15px;border-radius:16px';
    bar.append(view, dl);
    box.append(bar, el('p', 'note', 'Keep this link private. It gives access to your medical report.'));
  } catch (e) {
    box.replaceChildren(el('p', 'emptyrep', '⚠ ' + e.message));
  }
})();
