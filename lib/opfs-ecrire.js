/* Copie d'un gros fichier (carte MBTiles de plusieurs Go) dans le stockage privé de l'appli (OPFS), par morceaux.
   Safari (iPad, iPhone) n'a pas createWritable : il n'écrit dans ce stockage que depuis un worker, avec createSyncAccessHandle.
   Message reçu : { nom, fichier } ; messages envoyés : { avance: 0..1 }, puis { ok: true } ou { err: '…' }. */
self.onmessage = async e => {
  const { nom, fichier } = e.data || {};
  let h = null;
  try {
    const d = await navigator.storage.getDirectory(), fh = await d.getFileHandle(nom, { create: true });
    h = await fh.createSyncAccessHandle();
    await h.truncate(0);
    const N = 8 << 20;                                   // 8 Mo par morceau : peu de mémoire, même pour un fichier de 10 Go
    let pos = 0, n = 0;
    while (pos < fichier.size) {
      const b = new Uint8Array(await fichier.slice(pos, pos + N).arrayBuffer());
      let ecrit = 0;
      while (ecrit < b.length) {
        const k = await h.write(ecrit ? b.subarray(ecrit) : b, { at: pos + ecrit });
        if (!k) throw new Error("écriture refusée (plus de place ?)");
        ecrit += k;
      }
      pos += b.length;
      if (++n % 4 === 0) self.postMessage({ avance: pos / fichier.size });
    }
    await h.flush(); await h.close(); h = null;
    self.postMessage({ ok: true });
  } catch (x) {
    try { if (h) await h.close(); } catch (y) { /* déjà fermé */ }
    self.postMessage({ err: x && (x.name && x.name !== 'Error' ? x.name + ' : ' : '') + (x.message || x) || 'erreur inconnue' });
  }
};
