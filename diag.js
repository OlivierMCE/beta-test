/* Diagnostic : une erreur JavaScript de l'appli s'affiche en bas de l'écran au lieu de passer inaperçue
   (utile sur iPhone, où la console n'est pas visible). Code volontairement ancien (ES5) pour tourner sur tous les Safari. */
(function () {
  var vus = {}, n = 0;
  function montrer(txt) {
    if (!txt || vus[txt] || n >= 3 || !document.body) return;
    vus[txt] = 1; n++;
    var b = document.createElement('div');
    b.setAttribute('role', 'alert');
    b.style.cssText = 'position:fixed;left:10px;right:10px;bottom:calc(10px + env(safe-area-inset-bottom,0px));z-index:2147483647;' +
      'padding:10px 40px 10px 12px;border-radius:12px;background:#b3261e;color:#fff;font:13px/1.35 -apple-system,system-ui,sans-serif;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.3);word-break:break-word';
    b.textContent = 'Erreur EasyBrief : ' + txt + ' (fais une capture et envoie-la)';
    var x = document.createElement('button');
    x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', 'Fermer');
    x.style.cssText = 'position:absolute;top:4px;right:4px;width:32px;height:32px;border:0;background:transparent;color:#fff;font-size:16px';
    x.onclick = function () { b.parentNode && b.parentNode.removeChild(b); };
    b.appendChild(x);
    document.body.appendChild(b);
  }
  window.addEventListener('error', function (e) {
    if (!e || !e.message) return;
    var f = e.filename || '';
    if (f && f.indexOf(location.origin) !== 0) return;              // erreurs d'autres sites (Windy, Firebase…) ignorées
    if (/^Script error\.?$/.test(e.message)) return;
    montrer(e.message + (f ? ' · ' + f.split('/').pop().split('?')[0] + ':' + (e.lineno || '?') : ''));
  });
})();
