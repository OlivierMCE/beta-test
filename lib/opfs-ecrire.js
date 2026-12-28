/* Copie d'un gros fichier (carte MBTiles de plusieurs Go) dans le stockage privé de l'appli (OPFS), par morceaux.
   Utilisé sur tous les appareils : createSyncAccessHandle n'existe que dans un worker, et chaque morceau n'est lu qu'une fois
   le précédent écrit. (fichier.stream() ne convient pas : Safari lit alors tout le fichier en mémoire, sans attendre l'écriture.)
   Message reçu : { nom, fichier } ; messages envoyés : { avance: 0..1 }, puis { ok: true } ou { err: '…', lecture: true si le
   fichier choisi est devenu illisible }. */
/* un morceau du fichier choisi ; nouvel essai après une pause, car une lecture peut échouer un instant (carte SD, fichier du cloud) */
async function morceau(fichier, pos, n) {
  for (let essai = 0; ; essai++) {
    try { return new Uint8Array(await fichier.slice(pos, pos + n).arrayBuffer()); }
    catch (x) { if (essai === 2) { const e = new Error(x && x.name || 'lecture impossible'); e.lecture = true; throw e; } await new Promise(r => setTimeout(r, 400)); }
  }
}
self.onmessage = async e => {
  const { nom, fichier } = e.data || {};
  let h = null;
  try {
    const d = await navigator.storage.getDirectory(), fh = await d.getFileHandle(nom, { create: true });
    h = await fh.createSyncAccessHandle();
    await h.truncate(0);
    const N = 2 << 20;                                   // 2 Mo par morceau : peu de mémoire, même pour un fichier de 10 Go
    let pos = 0, n = 0;
    while (pos < fichier.size) {
      const b = await morceau(fichier, pos, N);
      if (!b.length) { const e = new Error('fichier incomplet'); e.lecture = true; throw e; }
      let ecrit = 0;
      while (ecrit < b.length) {
        const k = await h.write(ecrit ? b.subarray(ecrit) : b, { at: pos + ecrit });
        if (!k) throw new Error("écriture refusée (plus de place ?)");
        ecrit += k;
      }
      pos += b.length;
      if (++n % 16 === 0) self.postMessage({ avance: pos / fichier.size });
    }
    await h.flush(); await h.close(); h = null;
    self.postMessage({ ok: true });
  } catch (x) {
    try { if (h) await h.close(); } catch (y) { /* déjà fermé */ }
    self.postMessage({ lecture: !!(x && x.lecture), err: x && (x.name && x.name !== 'Error' ? x.name + ' : ' : '') + (x.message || x) || 'erreur inconnue' });
  }
};
