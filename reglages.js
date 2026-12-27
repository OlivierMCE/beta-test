/* Réglages EasyBrief : FIR affichées, modèle d'aérodromes, terrains ajoutés, créneau de vol, modèle pour la météo.
   Les modèles sont gardés sur l'appareil (localStorage « eb_modeles ») et synchronisés avec le compte de la personne
   dans Firestore (document modeles/{uid}). La page NOTAM relit ces réglages dès qu'ils changent. */
(() => {
  const FIRS = { LFBB: 'Bordeaux', LFEE: 'Reims', LFFF: 'Paris', LFMM: 'Marseille', LFRR: 'Brest' };
  const $ = id => document.getElementById(id);
  const lire = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
  const ecrire = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const codes = t => [...new Set(String(t || '').toUpperCase().split(/[^A-Z0-9]+/).filter(c => /^[A-Z]{2}[A-Z0-9]{2}$/.test(c)))];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nouvelId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  let modeles = lire('eb_modeles', []);
  const CRENEAU = { jour: 0, debut: '', fin: '', duree: '' };
  /* créneau : heure de décollage + temps de vol → heure d'atterrissage (fin), qui peut passer minuit */
  const minutes = h => { const m = /^(\d\d?):(\d\d)$/.exec(h || ''); return m ? +m[1] * 60 + +m[2] : null; };
  const hhmm = n => String(Math.floor(n / 60) % 24).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const dureeDe = cr => { if (cr.duree) return cr.duree; const a = minutes(cr.debut), b = minutes(cr.fin); const n = a != null && b != null ? ((b - a) + 1440) % 1440 : 0; return n ? hhmm(n) : ''; };
  let reg = Object.assign({ firs: Object.keys(FIRS), modele: null, ajouts: [], creneau: Object.assign({}, CRENEAU), meteo: false, manuel: false }, lire('eb_reglages', {}));
  if (!lire('eb_reglages', {}).creneau && localStorage.getItem('deco'))     // ancienne heure de décollage de la page Météo
    reg.creneau = { jour: +(localStorage.getItem('deco_jour') || 0), debut: localStorage.getItem('deco'), fin: localStorage.getItem('deco_fin') || '' };
  reg.creneau = Object.assign({}, CRENEAU, reg.creneau);
  let edition = null;                     // modèle en cours de modification dans le panneau
  let sync = 'local';                     // local | ok | erreur
  let syncErr = '';                       // code Firestore de la dernière erreur (permission-denied = règle absente)

  /* ---------- Synchronisation avec le compte ---------- */
  async function charger(c) {
    if (!c) return;
    try {
      const snap = await c.F.getDoc(c.F.doc(c.db, 'modeles', c.uid));
      const dist = snap.exists() ? snap.data() : null;
      const proprio = localStorage.getItem('eb_modeles_uid');
      if (dist && Array.isArray(dist.liste)) modeles = dist.liste;
      else if (proprio && proprio !== c.uid) modeles = [];          // modèles d'un autre compte sur cet appareil : on ne les reprend pas
      else if (modeles.length) await envoyer();                       // premiers modèles de ce compte : on les envoie
      if (dist && dist.reglages) reg = Object.assign(reg, dist.reglages);
      localStorage.setItem('eb_modeles_uid', c.uid);
      if (!modeles.some(m => m.id === reg.modele)) reg.modele = null;
      ecrire('eb_modeles', modeles); ecrire('eb_reglages', reg);
      sync = 'ok';
    } catch (e) { sync = 'erreur'; syncErr = e && e.code || ''; console.warn('Réglages : synchronisation impossible', e); }
    if (!$('reglages').hidden) dessiner();
  }
  async function envoyer() {
    const c = window.EB_COMPTE;
    if (!c) { sync = 'local'; return; }
    try {
      await c.F.setDoc(c.F.doc(c.db, 'modeles', c.uid), { liste: modeles, reglages: { firs: reg.firs, modele: reg.modele, meteo: !!reg.meteo, manuel: !!reg.manuel }, maj: Date.now() }, { merge: true });   // merge : garde les avions de la page Navigation
      localStorage.setItem('eb_modeles_uid', c.uid);
      sync = 'ok';
    } catch (e) { sync = 'erreur'; syncErr = e && e.code || ''; console.warn('Réglages : enregistrement sur le compte impossible', e); }
  }
  addEventListener('eb-compte', e => charger(e.detail));
  if (window.EB_COMPTE) charger(window.EB_COMPTE);
  addEventListener('eb-session', () => {
    if (!window.EB_SESSION) fermer();                                // déconnecté : on ne laisse pas le panneau ouvert derrière l'écran de connexion
    else if (!boite.hidden && window.EB_blocCompte) window.EB_blocCompte($('rg-compte'));
  });

  /* ---------- Panneau ---------- */
  const css = document.createElement('style');
  css.textContent = `
  #reglages{position:fixed;top:0;right:0;bottom:0;left:0;z-index:50;display:flex;align-items:center;justify-content:center;padding:24px 16px;
    background:rgba(10,15,26,.38);-webkit-backdrop-filter:blur(8px) saturate(140%);backdrop-filter:blur(8px) saturate(140%);animation:rgVoile .3s ease both}
  #reglages[hidden]{display:none}
  #reglages.sortie{animation:rgVoileOut .22s ease both}
  #reglages .feuille{--r:22px;position:relative;width:100%;max-width:580px;max-height:min(860px,calc(100vh - 48px));max-height:min(860px,calc(100dvh - 48px));display:flex;flex-direction:column;
    background:var(--bg);color:var(--ink);border-radius:var(--r);overflow:hidden;
    box-shadow:0 0 0 1px var(--sep),0 30px 80px -20px rgba(10,15,26,.45),0 12px 30px -12px rgba(10,15,26,.25);animation:rgIn .42s var(--ease2,cubic-bezier(.22,1,.36,1)) both}
  #reglages.sortie .feuille{animation:rgOut .22s ease both}
  @keyframes rgVoile{from{opacity:0}}@keyframes rgVoileOut{to{opacity:0}}
  @keyframes rgIn{from{opacity:0;transform:translateY(16px) scale(.98)}}@keyframes rgOut{to{opacity:0;transform:translateY(10px) scale(.985)}}
  @media (max-width:600px){
    #reglages{align-items:flex-end;padding:0}
    #reglages .feuille{max-width:none;max-height:calc(100vh - env(safe-area-inset-top) - 18px);max-height:calc(100dvh - env(safe-area-inset-top) - 18px);border-radius:var(--r) var(--r) 0 0}
    @keyframes rgIn{from{transform:translateY(100%)}}@keyframes rgOut{to{transform:translateY(100%)}}
    #reglages .feuille::before{content:"";position:absolute;top:7px;left:50%;width:38px;height:5px;margin-left:-19px;border-radius:3px;background:var(--sep);z-index:2}
  }
  #reglages *{box-sizing:border-box}
  #reglages .tete{display:flex;align-items:flex-start;gap:12px;padding:22px 22px 14px;border-bottom:1px solid var(--sep);background:var(--bg)}
  #reglages .tete div{flex:1;min-width:0}
  #reglages h2{margin:0;font:700 24px/1.1 'Inter Tight',Inter,-apple-system,sans-serif;letter-spacing:-.025em}
  #reglages .tete p{margin:5px 0 0;font-size:12.5px;line-height:1.45;color:var(--sub)}
  #reglages .x{flex:none;width:32px;height:32px;border-radius:50%;border:0;display:grid;place-items:center;background:var(--fill);color:var(--sub);cursor:pointer;transition:background .2s,color .2s}
  #reglages .x:hover{color:var(--ink)}
  #reglages .x svg{width:14px;height:14px}
  #reglages .corps{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:6px 22px 22px}
  #reglages h3{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:22px 4px 8px;font:600 11px Inter,sans-serif;letter-spacing:.09em;text-transform:uppercase;color:var(--sub)}
  #reglages .groupe{background:var(--card);border:1px solid var(--sep);border-radius:16px;overflow:hidden}
  #reglages .groupe>.l{display:flex;align-items:center;gap:12px;padding:12px 14px;min-height:50px}
  #reglages .groupe>.l+.l{border-top:1px solid var(--sep)}
  #reglages .l .lib{flex:1;min-width:0;font-size:15px;font-weight:500}
  #reglages .l .lib small{display:block;margin-top:2px;font-size:12.5px;font-weight:400;color:var(--sub);line-height:1.4}
  #reglages .aide{margin:8px 4px 0;font-size:12.5px;color:var(--sub);line-height:1.45}
  #reglages .mono{font-family:'JetBrains Mono',ui-monospace,Menlo,monospace!important;letter-spacing:.02em}
  /* FIR */
  #reglages .firs{display:grid;grid-template-columns:repeat(5,1fr);gap:8px}
  @media (max-width:460px){#reglages .firs{grid-template-columns:repeat(3,1fr)}#reglages .choix select{flex-basis:100%}#reglages .choix .bouton{flex:1}}
  #reglages .fir{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:3px;padding:11px 12px;border-radius:14px;border:1px solid var(--sep);
    background:var(--card);color:var(--ink);cursor:pointer;text-align:left;font:inherit;transition:border-color .2s,background .2s,box-shadow .2s;-webkit-tap-highlight-color:transparent}
  #reglages .fir b{font:700 14px 'JetBrains Mono',ui-monospace,monospace;letter-spacing:.02em}
  #reglages .fir small{font-size:12px;color:var(--sub)}
  #reglages .fir i{position:absolute;top:10px;right:10px;width:16px;height:16px;border-radius:50%;border:1.5px solid var(--sep);transition:all .2s}
  #reglages .fir[aria-pressed=true]{border-color:var(--blue);background:var(--card); background:color-mix(in srgb,var(--blue) 7%,var(--card));box-shadow:0 0 0 1px var(--blue) inset}
  #reglages .fir[aria-pressed=true] i{border-color:var(--blue);background:var(--blue) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4.5 8.2 7 10.6l4.5-5' fill='none' stroke='white' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/100% no-repeat}
  /* champs */
  #reglages select,#reglages input[type=text],#reglages input[type=time]{font:inherit;font-size:16px;height:44px;padding:0 12px;border-radius:12px;border:1px solid var(--sep);
    background:var(--fill);color:var(--ink);min-width:0;outline:0;transition:border-color .2s,box-shadow .2s,background .2s}
  #reglages select:focus,#reglages input:focus{border-color:var(--blue);background:var(--card);box-shadow:0 0 0 3px color-mix(in srgb,var(--blue) 22%,transparent)}
  #reglages select{flex:1 1 200px;-webkit-appearance:none;appearance:none;padding-right:36px;cursor:pointer;
    background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 4.5 6 7.5l3-3' fill='none' stroke='%238891A0' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat:no-repeat;background-position:right 12px center;background-size:12px}
  #reglages input[type=text]{width:100%;text-transform:uppercase;font-family:'JetBrains Mono',ui-monospace,monospace!important;font-size:15px;letter-spacing:.04em}
  #reglages input.nom{text-transform:none;font-family:Inter,-apple-system,sans-serif!important;letter-spacing:0;font-size:16px}
  #reglages input::placeholder{color:var(--sub);opacity:.75;text-transform:none;letter-spacing:0}
  #reglages .pile{display:grid;gap:10px;padding:14px}
  #reglages .ligne{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  /* boutons */
  #reglages .bouton{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:44px;border:1px solid var(--sep);border-radius:12px;padding:0 14px;
    background:var(--card);color:var(--ink);font:600 14px Inter,sans-serif;cursor:pointer;white-space:nowrap;transition:transform .2s var(--ease2),background .2s,opacity .2s}
  #reglages .bouton:active{transform:scale(.97)}
  #reglages .bouton svg{width:15px;height:15px}
  #reglages .bouton.principal{background:var(--ink);color:var(--bg);border-color:transparent}
  #reglages .bouton.danger{color:#D92D20;margin-left:auto}
  #reglages .bouton.lien{border:0;background:none;color:var(--blue);padding:0 4px;height:auto}
  /* aérodromes du modèle */
  #reglages .codes{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 14px}
  #reglages .codes span{font:600 12px 'JetBrains Mono',ui-monospace,monospace;padding:4px 8px;border-radius:7px;background:var(--fill);color:var(--ink);letter-spacing:.03em}
  #reglages .editeur{border-top:1px solid var(--sep);background:var(--fill); background:color-mix(in srgb,var(--fill) 55%,var(--card))}
  #reglages .editeur .titre{font:600 13px Inter,sans-serif;color:var(--ink)}
  /* état de synchro */
  #reglages .sync{display:inline-flex;align-items:center;gap:6px;font:500 11px Inter,sans-serif;letter-spacing:0;text-transform:none;color:var(--sub)}
  #reglages .sync i{width:7px;height:7px;border-radius:50%;background:#D98200}
  #reglages .sync.ok i{background:#12B76A}#reglages .sync.erreur i{background:#D92D20}
  /* segment Aujourd'hui / Demain */
  #reglages .seg{display:grid;grid-template-columns:1fr 1fr;padding:3px;border-radius:12px;background:var(--fill);flex:1 1 220px}
  #reglages .seg button{height:36px;border:0;border-radius:9px;background:none;color:var(--sub);font:500 14px Inter,sans-serif;cursor:pointer;transition:background .25s,color .25s,box-shadow .25s}
  #reglages .seg button[aria-pressed=true]{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 3px rgba(11,18,32,.14),0 0 0 .5px rgba(11,18,32,.06)}
  #reglages .heures{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}
  #reglages .heures > label{min-width:0}
  #reglages .heures input,#reglages .heures select{width:100%;min-width:0;box-sizing:border-box;flex:none;-webkit-appearance:none;appearance:none}
  #reglages label.heure{display:flex;flex-direction:column;gap:6px;font:600 11px Inter,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--sub)}
  #reglages label.heure input{width:100%;font-family:'JetBrains Mono',ui-monospace,monospace!important;font-size:16px}
  #reglages .utc{font:600 10px 'JetBrains Mono',monospace;letter-spacing:.06em;padding:3px 6px;border-radius:6px;background:var(--fill);color:var(--sub)}
  /* interrupteur */
  #reglages .inter{position:relative;flex:none;width:51px;height:31px}
  #reglages .inter input{position:absolute;top:0;right:0;bottom:0;left:0;opacity:0;margin:0;cursor:pointer;z-index:1}
  #reglages .inter span{position:absolute;top:0;right:0;bottom:0;left:0;border-radius:999px;background:var(--pill,var(--fill));transition:background .25s}
  #reglages .inter span::after{content:"";position:absolute;top:2px;left:2px;width:27px;height:27px;border-radius:50%;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.18),0 0 0 .5px rgba(0,0,0,.04);transition:transform .3s var(--ease2,ease)}
  #reglages .inter input:checked+span{background:#12B76A}
  #reglages .inter input:checked+span::after{transform:translateX(20px)}
  #reglages .inter input:focus-visible+span{box-shadow:0 0 0 3px color-mix(in srgb,var(--blue) 30%,transparent)}
  /* briefing : mode manuel et import */
  #reglages .l .actions{flex:none;display:flex;gap:6px}
  #reglages .l .bouton{height:36px;padding:0 12px;font-size:13.5px}
  #reglages a.bouton{text-decoration:none}
  #reglages .l .bouton svg{width:14px;height:14px}
  #reglages .mode-ico{flex:none;width:30px;height:30px;border-radius:9px;display:grid;place-items:center;color:#fff;background:#12B76A;transition:background .35s}
  #reglages .mode-ico svg{width:17px;height:17px}
  #reglages .mode-ico .m{display:none}
  #reglages .groupe.manuel .mode-ico{background:#8E8E93}
  #reglages .groupe.manuel .mode-ico .a{display:none}#reglages .groupe.manuel .mode-ico .m{display:block}
  #reglages .mode-txt{display:grid}
  #reglages .mode-txt>small>span{display:block;transition:opacity .3s,transform .35s var(--ease2,ease)}
  #reglages .mode-txt>small{display:grid!important}
  #reglages .mode-txt>small>span{grid-area:1/1}
  #reglages .groupe .mode-txt .t-m,#reglages .groupe.manuel .mode-txt .t-a{opacity:0;transform:translateY(4px);pointer-events:none}
  #reglages .groupe.manuel .mode-txt .t-m{opacity:1;transform:none}
  #reglages .l.import{transition:background .35s}
  #reglages .groupe.manuel .l.import{background:var(--card); background:color-mix(in srgb,var(--blue) 7%,var(--card))}
  #reglages .l.import .bouton.pdf{transition:background .3s,color .3s,border-color .3s,transform .2s var(--ease2)}
  #reglages .groupe.manuel .l.import .bouton.pdf{background:var(--blue);color:#fff;border-color:transparent}
  @media (max-width:460px){#reglages .l.nf,#reglages .l.import{flex-wrap:wrap}#reglages .l.nf .actions,#reglages .l.import .actions{width:100%}#reglages .l.nf .actions .bouton,#reglages .l.import .actions .bouton{flex:1}#reglages .l.import .bouton.pdf{flex:2}}
  /* pied */
  #reglages .pied{display:flex;gap:10px;justify-content:flex-end;padding:14px 22px calc(14px + env(safe-area-inset-bottom));border-top:1px solid var(--sep);background:var(--bg)}
  #reglages .pied .bouton{height:44px;padding:0 20px;font-size:15px}
  @media (max-width:600px){#reglages .pied .bouton{flex:1}}
  @media (prefers-reduced-motion: reduce){#reglages,#reglages .feuille{animation:none!important}}
  `;
  document.head.appendChild(css);

  const boite = document.createElement('div');
  boite.id = 'reglages'; boite.hidden = true;
  boite.setAttribute('role', 'dialog'); boite.setAttribute('aria-modal', 'true'); boite.setAttribute('aria-labelledby', 'rg-titre');
  boite.innerHTML = '<div class="feuille" id="rg-feuille"></div>';
  document.body.appendChild(boite);
  boite.addEventListener('click', e => { if (e.target === boite) fermer(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !boite.hidden) fermer(); });


  function dessiner() {
    const m = modeles.find(x => x.id === reg.modele);
    const etatSync = sync === 'ok' ? 'Synchronisé'
      : sync === 'erreur' ? (syncErr === 'permission-denied' ? 'Synchro refusée (règle Firestore)' : 'Synchro impossible')
      : 'Sur cet appareil';
    const titreSync = sync === 'ok' ? 'Modèles synchronisés avec ton compte.'
      : sync === 'erreur' ? (syncErr === 'permission-denied'
        ? 'Modèles gardés sur cet appareil : Firestore refuse l\u2019accès. Ajoute la règle « modeles/{uid} » (voir le README) dans la console Firebase.'
        : 'Modèles gardés sur cet appareil : la synchronisation avec le compte a échoué' + (syncErr ? ' (' + syncErr + ')' : '') + '.')
      : 'Modèles gardés sur cet appareil (synchronisés dès que tu es connecté).';
    const cr = reg.creneau;
    const corps = $('rg-corps'), defil = corps ? corps.scrollTop : 0;
    const ico = {
      x: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 3l8 8M11 3l-8 8"/></svg>',
      plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>',
      lien: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h4v4M13 3 7.5 8.5M11.5 9.5V13H3V4.5h3.5"/></svg>',
      doc: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5z"/><path d="M9.5 2v3.5H13M8 7.5v4M6.2 9.8 8 11.6l1.8-1.8"/></svg>',
      crayon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 2.5l3 3L6 13H3v-3z"/></svg>'
    };
    $('rg-feuille').innerHTML = `
      <div class="tete">
        <div>
          <h2 id="rg-titre">Réglages</h2>
          <p>FIR, aérodromes et créneau du briefing NOTAM, import manuel. Seul SOFIA-Briefing fait foi.</p>
        </div>
        <button type="button" class="x" id="rg-x" aria-label="Fermer">${ico.x}</button>
      </div>
      <div class="corps" id="rg-corps">
      <div id="rg-compte"></div>

      <h3>Briefing NOTAM</h3>
      <div class="groupe${reg.manuel ? ' manuel' : ''}" id="rg-gbrief">
        <label class="l" for="rg-manuel">
          <span class="mode-ico" aria-hidden="true">
            <svg class="a" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18a4.5 4.5 0 0 1-.7-8.95A6 6 0 0 1 17.9 8.5 4 4 0 0 1 17.5 18"/><path d="m9.5 15 2.5 2.5 2.5-2.5M12 11v6.5"/></svg>
            <svg class="m" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 11V5.5a1.5 1.5 0 0 1 3 0V10m0-1.5a1.5 1.5 0 0 1 3 0V10m0-.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.6a6 6 0 0 1-4.6-2.2L4.6 16a1.5 1.5 0 0 1 2.3-1.9L8 15.3"/></svg>
          </span>
          <span class="lib mode-txt">Mode manuel<small><span class="t-a">Désactivé : le briefing est téléchargé tout seul chaque jour (le matin, et vers 16 h pour le lendemain).</span><span class="t-m">Activé : rien n’est chargé automatiquement, tu importes toi-même le PDF de SOFIA-Briefing.</span></small></span>
          <span class="inter"><input type="checkbox" role="switch" id="rg-manuel"${reg.manuel ? ' checked' : ''}><span></span></span>
        </label>
        <div class="l import">
          <span class="lib">Importer un briefing<small>PIB imprimé de SOFIA-Briefing (PDF), même en mode automatique.</small></span>
          <span class="actions">
            <a class="bouton" href="https://sofia-briefing.aviation-civile.gouv.fr/sofia/pages/prepavol.html" target="_blank" rel="noopener" title="Ouvrir SOFIA-Briefing" aria-label="Ouvrir SOFIA-Briefing">${ico.lien}SOFIA</a>
            <button type="button" class="bouton pdf" id="rg-pdf">${ico.doc}Choisir un PDF</button>
          </span>
        </div>
        <div class="l nf">
          <span class="lib">Non facteurs<small>Liste des NOTAM déjà pris en compte, à reprendre d’un jour à l’autre.</small></span>
          <span class="actions">
            <button type="button" class="bouton" id="rg-nf-imp">Importer</button>
            <button type="button" class="bouton" id="rg-nf-exp">Exporter</button>
          </span>
        </div>
      </div>

      <h3>FIR à afficher</h3>
      <div class="firs" id="rg-firs">${Object.entries(FIRS).map(([c, n]) =>
        `<button type="button" class="fir" data-fir="${c}" aria-pressed="${reg.firs.includes(c)}"><b>${c}</b><small>${n}</small><i aria-hidden="true"></i></button>`).join('')}</div>

      <h3>Modèle d'aérodromes <span class="sync ${sync}" title="${titreSync}"><i></i>${etatSync}</span></h3>
      <div class="groupe">
        <div class="pile">
          <div class="ligne choix">
            <select id="rg-modele" aria-label="Modèle d'aérodromes">
              <option value="">Aucun modèle</option>
              ${modeles.map(x => `<option value="${esc(x.id)}"${x.id === reg.modele ? ' selected' : ''}>${esc(x.nom)} (${x.ad.length})</option>`).join('')}
            </select>
            ${m ? `<button type="button" class="bouton" id="rg-modifier">${ico.crayon}Modifier</button>` : ''}
            <button type="button" class="bouton" id="rg-nouveau">${ico.plus}Nouveau</button>
          </div>
        </div>
        ${m && !edition ? `<div class="codes">${m.ad.map(c => `<span>${esc(c)}</span>`).join('')}</div>` : ''}
        ${edition ? `
        <div class="editeur pile">
          <div class="titre">${modeles.some(x => x.id === edition.id) ? 'Modifier le modèle' : 'Nouveau modèle'}</div>
          <input type="text" class="nom" id="rg-nom" placeholder="Nom du modèle (ex. Navigation Sud-Ouest)" value="${esc(edition.nom)}" aria-label="Nom du modèle">
          <input type="text" id="rg-ads" placeholder="Codes OACI (ex. LFBH LFBL LFBI)" value="${esc(edition.ad.join(' '))}" aria-label="Aérodromes du modèle" autocapitalize="characters" spellcheck="false">
          <div class="ligne">
            <button type="button" class="bouton principal" id="rg-enreg">Enregistrer</button>
            <button type="button" class="bouton" id="rg-annuler">Annuler</button>
            ${modeles.some(x => x.id === edition.id) ? '<button type="button" class="bouton danger" id="rg-suppr">Supprimer</button>' : ''}
          </div>
        </div>` : ''}
      </div>

      <h3>Aérodromes ajoutés</h3>
      <input type="text" id="rg-ajouts" placeholder="En plus du modèle (ex. LFCY LFDN)" value="${esc(reg.ajouts.join(' '))}" autocapitalize="characters" spellcheck="false" aria-label="Aérodromes ajoutés">

      <h3>Créneau de vol <span class="utc">UTC</span></h3>
      <div class="groupe">
        <div class="pile">
          <div class="seg" id="rg-cjour" role="group" aria-label="Jour du vol">
            <button type="button" data-j="0" aria-pressed="${!cr.jour}">Aujourd'hui</button>
            <button type="button" data-j="1" aria-pressed="${!!cr.jour}">Demain</button>
          </div>
          <div class="heures">
            <label class="heure">Décollage <input type="time" id="rg-debut" value="${esc(cr.debut)}"></label>
            <label class="heure">Temps de vol <select id="rg-duree" aria-label="Temps de vol">
              <option value="">—</option>${(() => { const d = dureeDe(cr), md = minutes(d); let o = md && md % 15 ? `<option value="${d}" selected>${Math.floor(md / 60)} h ${String(md % 60).padStart(2, '0')}</option>` : ''; for (let n = 15; n <= 720; n += 15) { const v = hhmm(n); o += `<option value="${v}"${v === d ? ' selected' : ''}>${Math.floor(n / 60)} h ${String(n % 60).padStart(2, '0')}</option>`; } return o; })()}
            </select></label>
          </div>
          <div class="ligne" style="justify-content:space-between">
            <span class="aide" style="margin:0">Sans heures : toute la journée.</span>
            <button type="button" class="bouton lien" id="rg-cx">Effacer les heures</button>
          </div>
        </div>
      </div>
      <p class="aide">Seuls les NOTAM actifs pendant le créneau (dates de début et de fin) et les périodes de TAF qui le recouvrent sont affichés. Le briefing du lendemain est prêt vers 16 h.</p>

      <h3>Météo</h3>
      <div class="groupe">
        <label class="l" for="rg-meteo">
          <span class="lib">Météo des aérodromes du modèle<small>Sinon, la météo garde les aérodromes saisis à la main dans sa page.</small></span>
          <span class="inter"><input type="checkbox" role="switch" id="rg-meteo"${reg.meteo ? ' checked' : ''}><span></span></span>
        </label>
      </div>
      </div>

      <div class="pied">
        <button type="button" class="bouton" id="rg-fermer">Fermer</button>
        <button type="button" class="bouton principal" id="rg-ok">Appliquer</button>
      </div>`;
    if (defil) $('rg-corps').scrollTop = defil;
    $('rg-x').onclick = fermer;
    if (window.EB_blocCompte) window.EB_blocCompte($('rg-compte'));

    $('rg-firs').onclick = e => {
      const b = e.target.closest('[data-fir]'); if (!b) return;
      const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on);
    };
    $('rg-modele').onchange = e => { lireChamps(); reg.modele = e.target.value || null; edition = null; dessiner(); };
    $('rg-nouveau').onclick = () => { lireChamps(); edition = { id: nouvelId(), nom: '', ad: [] }; dessiner(); $('rg-nom').focus(); };
    if ($('rg-modifier')) $('rg-modifier').onclick = () => { lireChamps(); edition = JSON.parse(JSON.stringify(m)); dessiner(); };
    if (edition) {
      $('rg-annuler').onclick = () => { lireChamps(); edition = null; dessiner(); };
      $('rg-enreg').onclick = () => { if (enregistrerEdition()) dessiner(); };
      if ($('rg-suppr')) $('rg-suppr').onclick = async () => {
        lireChamps();
        modeles = modeles.filter(x => x.id !== edition.id);
        if (reg.modele === edition.id) reg.modele = null;
        edition = null; ecrire('eb_modeles', modeles);
        await envoyer(); dessiner();
      };
    }
    $('rg-cjour').onclick = e => {
      const b = e.target.closest('[data-j]'); if (!b) return;
      $('rg-cjour').querySelectorAll('[data-j]').forEach(x => x.setAttribute('aria-pressed', x === b));
    };
    $('rg-cx').onclick = () => { $('rg-debut').value = ''; $('rg-duree').value = ''; };
    $('rg-manuel').onchange = e => $('rg-gbrief').classList.toggle('manuel', e.target.checked);
    $('rg-pdf').onclick = () => fichiers.pdf.click();
    $('rg-nf-imp').onclick = () => fichiers.nf.click();
    $('rg-nf-exp').onclick = () => versNotam(n => n.exporterListe());
    $('rg-fermer').onclick = fermer;
    $('rg-ok').onclick = appliquer;
  }

  // enregistre le modèle en cours d'édition (sur l'appareil tout de suite, sur le compte en arrière-plan)
  function enregistrerEdition() {
    const nom = $('rg-nom').value.trim(), ad = codes($('rg-ads').value);
    if (!nom) { $('rg-nom').focus(); return false; }
    if (!ad.length) { $('rg-ads').focus(); return false; }
    lireChamps();
    const neuf = { id: edition.id, nom, ad };
    const i = modeles.findIndex(x => x.id === edition.id);
    if (i >= 0) modeles[i] = neuf; else modeles.push(neuf);
    reg.modele = neuf.id; edition = null;
    ecrire('eb_modeles', modeles); ecrire('eb_reglages', reg);
    envoyer().then(() => { if (!boite.hidden) { lireChamps(); dessiner(); } });
    return true;
  }

  // garde ce qui est saisi quand le panneau se redessine
  function lireChamps() {
    if (!$('rg-firs')) return;
    reg.firs = [...$('rg-firs').querySelectorAll('[data-fir]')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.fir);
    reg.ajouts = codes($('rg-ajouts').value);
    reg.creneau = {
      jour: +(($('rg-cjour').querySelector('[aria-pressed=true]') || {}).dataset || {}).j || 0,
      debut: $('rg-debut').value || '', duree: $('rg-duree').value || '', fin: ''
    };
    const a = minutes(reg.creneau.debut), d = minutes(reg.creneau.duree);
    if (a != null && d) reg.creneau.fin = hhmm((a + d) % 1440);
    reg.meteo = $('rg-meteo').checked;
    reg.manuel = $('rg-manuel').checked;
  }

  /* ---------- Import manuel : fichiers choisis ici, lus par la page NOTAM ---------- */
  const fichiers = {};
  [['pdf', '.pdf,application/pdf', n => f => n.importer(f)], ['nf', '.json,application/json', n => f => n.importerListe(f)]].forEach(([k, accept, faire]) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.hidden = true;
    i.addEventListener('change', () => {
      const f = i.files && i.files[0]; i.value = ''; if (!f) return;
      if (k === 'pdf') { lireChamps(); ecrire('eb_reglages', reg); envoyer(); }     // garde le mode choisi (le briefing auto ne remplace pas ce PDF)
      versNotam(n => faire(n)(f));
    });
    document.body.appendChild(i); fichiers[k] = i;
  });
  // ferme les Réglages, montre la page NOTAM et attend qu'elle soit prête
  function versNotam(faire) {
    fermer();
    const onglet = document.querySelector('#bascule [data-v="notam"]');
    if (onglet && onglet.getAttribute('aria-selected') !== 'true') onglet.click();
    const t0 = Date.now();
    (function attendre() {
      let n = null;
      try { const f = $('notam'); n = f && f.contentWindow && f.contentWindow.EB_notam; } catch (e) {}
      if (n) faire(n); else if (Date.now() - t0 < 20000) setTimeout(attendre, 120);
    })();
  }

  function appliquer() {
    if (edition && !enregistrerEdition()) return;     // modèle en cours : on l'enregistre d'abord
    lireChamps();
    if (!reg.firs.length) reg.firs = Object.keys(FIRS);
    ecrire('eb_reglages', reg);
    // la page NOTAM (même site) relit les réglages ; appel direct en plus pour le cas où elle est déjà ouverte
    try {
      const w = $('notam') && $('notam').contentWindow;
      if (w && w.EB_notam) w.EB_notam.majMode();
      if (w && w.EB_briefing && !reg.manuel) w.EB_briefing(false);
    } catch (e) {}
    envoyer();
    // météo : créneau de vol (clés lues par la page Météo) et, en option, aérodromes du modèle
    let recharger = false;
    const avant = ['deco', 'deco_fin', 'deco_jour'].map(k => localStorage.getItem(k) || '').join('|');
    const cr = reg.creneau;
    if (cr.debut || cr.fin) {
      localStorage.setItem('deco', cr.debut || '00:00');
      if (cr.fin) localStorage.setItem('deco_fin', cr.fin); else localStorage.removeItem('deco_fin');
    } else { localStorage.removeItem('deco'); localStorage.removeItem('deco_fin'); }
    localStorage.setItem('deco_jour', String(cr.jour || 0));
    if (['deco', 'deco_fin', 'deco_jour'].map(k => localStorage.getItem(k) || '').join('|') !== avant) recharger = true;
    const m = modeles.find(x => x.id === reg.modele);
    if (reg.meteo && m) {
      const ids = [...new Set(m.ad.concat(reg.ajouts))].join(',');
      if (ids !== localStorage.getItem('cwx_ids')) { localStorage.setItem('cwx_ids', ids); recharger = true; }
    }
    fermer();
    if (recharger) location.reload();
  }

  async function ouvrir() {
    reg = Object.assign(reg, lire('eb_reglages', {})); modeles = lire('eb_modeles', modeles);
    reg.creneau = Object.assign({}, CRENEAU, reg.creneau);
    edition = null; boite.classList.remove('sortie'); boite.hidden = false; dessiner();
    document.documentElement.style.overflow = 'hidden';
  }
  function fermer() {
    if (boite.hidden || boite.classList.contains('sortie')) return;
    const fin = () => { if (!boite.classList.contains('sortie')) return; boite.classList.remove('sortie'); boite.hidden = true; };
    boite.classList.add('sortie');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) fin(); else setTimeout(fin, 210);
    document.documentElement.style.overflow = ''; $('reglages-btn') && $('reglages-btn').focus();
  }

  const btn = $('reglages-btn');
  // dans la vue Navigation, la roue dentée ouvre les réglages de la carte (cartes importées, avions)
  if (btn) btn.addEventListener('click', () => { if (document.body.classList.contains('vnav') && window.ouvrirReglagesNav && window.ouvrirReglagesNav()) return; ouvrir(); });
})();
