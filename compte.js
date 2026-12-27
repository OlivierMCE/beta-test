/* Bloc « compte » des Réglages : adresse e-mail, appareil et bouton « Se déconnecter ».
   Dessiné en haut des Réglages de l'appli (reglages.js) et de ceux de la carte Navigation (nav.html, dans un cadre).
   La session vient de auth.js (EB_SESSION) ; sans comptes configurés, le bloc reste vide. */
(() => {
  const CSS = `
  .bloc-compte{display:flex;align-items:center;flex-wrap:wrap;gap:10px 12px;margin:14px 0 4px;padding:12px 14px;border-radius:16px;background:var(--card);border:1px solid var(--sep);color:var(--ink);font-family:Inter,-apple-system,sans-serif;text-align:left}
  .bloc-compte .bc-i{flex:none;display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:var(--fill);color:var(--sub)}
  .bloc-compte .bc-i svg{width:20px;height:20px}
  .bloc-compte .bc-t{flex:1 1 150px;min-width:0}
  .bloc-compte .bc-t b{display:block;font-size:15px;font-weight:600;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .bloc-compte .bc-t small{display:block;margin-top:2px;font-size:12.5px;line-height:1.4;color:var(--sub)}
  .bloc-compte button{flex:none;min-height:40px;padding:0 14px;border:0;border-radius:12px;background:var(--fill);color:#D92D20;font:600 14px Inter,-apple-system,sans-serif;cursor:pointer}
  .bloc-compte button:disabled{opacity:.55;cursor:default}
  .bloc-compte .bc-m{flex:1 1 100%;margin:0;font-size:13px;line-height:1.45;color:var(--ink)}
  .bloc-compte .bc-m[hidden]{display:none}
  @media (max-width:460px){.bloc-compte button{flex:1 1 100%}}
  @media (prefers-color-scheme:dark){.bloc-compte button{color:#FF8A80}}`;
  const RAISONS = {
    reseau: 'Pas de réponse du serveur : la place de cet appareil n’a pas pu être libérée. Réessaie avec une connexion.',
    regle: 'Le serveur a refusé de libérer la place de cet appareil. Préviens l’administrateur.'
  };
  window.EB_blocCompte = zone => {
    if (!zone) return;
    const s = window.EB_SESSION, doc = zone.ownerDocument;
    zone.textContent = '';
    if (!s) return;
    if (!doc.getElementById('bloc-compte-css')) { const c = doc.createElement('style'); c.id = 'bloc-compte-css'; c.textContent = CSS; doc.head.appendChild(c); }
    zone.innerHTML = `<div class="bloc-compte">
      <span class="bc-i" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/></svg></span>
      <span class="bc-t"><b></b><small>Se déconnecter libère cet appareil.</small></span>
      <button type="button">Se déconnecter</button>
      <p class="bc-m" role="status" hidden></p></div>`;
    zone.querySelector('b').textContent = s.email;
    const b = zone.querySelector('button'), m = zone.querySelector('.bc-m');
    let quandMeme = false;
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Déconnexion…'; m.hidden = true;
      const r = await s.sortir(quandMeme);
      if (!r) return;                                         // déconnecté : l'écran de connexion a pris la place
      // hors ligne dès l'ouverture, la session ne peut pas être fermée : on ne propose que de réessayer
      quandMeme = !!window.EB_COMPTE;
      b.disabled = false; b.textContent = quandMeme ? 'Se déconnecter quand même' : 'Réessayer';
      m.textContent = window.EB_COMPTE ? RAISONS[r] : 'Pas de connexion : la déconnexion se fait en ligne. Rouvre l’appli avec du réseau.'; m.hidden = false;
    };
  };
})();
