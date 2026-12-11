/* Clinic QR card + live refresh when patients check in by QR */
(async () => {
  const q = s => document.querySelector(s);
  try {
    const r = await fetch('/api/clinics/qr');
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'QR failed');
    q('#clQrImg').src = d.image;
    q('#clQrUrl').textContent = d.url;
    if (d.local) {
      const w = q('#clQrWarn');
      w.style.display = 'block';
      w.textContent = "⚠ This QR points to localhost, which a patient's phone cannot open. Set BASE_URL in .env to your computer's Wi-Fi address (e.g. http://192.168.1.10:5000) or your https domain, then restart the server.";
    }
    q('#clQrPrint').onclick = () => {
      const w = window.open('', '_blank');
      if (!w) return alert('Allow pop-ups to print the QR.');
      const doc = w.document;
      doc.open(); doc.write('<!doctype html><title>Clinic QR</title><body style="font-family:sans-serif;text-align:center"></body>'); doc.close();
      const img = doc.createElement('img'); img.style.width = '420px';
      img.onload = () => { w.focus(); w.print(); };
      img.src = d.image;
      const t = doc.createElement('h2'); t.textContent = 'Scan to check in & get your token';
      doc.body.append(img, t);
    };
  } catch (e) { const u = q('#clQrUrl'); if (u) u.textContent = e.message; }
  // staff see QR check-ins without reloading
  setInterval(() => { if (!document.hidden && typeof refresh === 'function') refresh(); }, 20000);
})();
