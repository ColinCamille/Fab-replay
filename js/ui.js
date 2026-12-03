/* ============================================================
   UI — fenêtres intégrées au site (remplacent alert / confirm / prompt).
   Toutes renvoient une Promise :
     UI.alert(msg, {title})                      → undefined
     UI.confirm(msg, {title, ok, cancel, danger}) → true / false
     UI.prompt(msg, {title, value, placeholder, ok, type,
                     require: 'MOT'})            → texte / null (annulé)
   `require` : le bouton de validation reste grisé tant que le champ ne vaut pas
   exactement ce mot (confirmation explicite des actions destructives).
   `msg` est du TEXTE (échappé) ; `html: true` pour passer du HTML maîtrisé.
   Entrée = valider, Échap / clic hors fenêtre = annuler, focus piégé dedans,
   focus rendu à l'élément d'origine à la fermeture.
   ============================================================ */
(function (root) {
  'use strict';
  const D = root.document;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const body = (msg, o) => (o && o.html) ? String(msg || '') : esc(msg).replace(/\n/g, '<br>');

  // Une seule fenêtre à la fois : les suivantes attendent leur tour.
  let queue = Promise.resolve();
  function open(kind, msg, o) {
    o = o || {};
    const run = () => new Promise(resolve => {
      const back = D.createElement('div');
      back.className = 'ui-dlg-back';
      const isPrompt = kind === 'prompt';
      const okLbl = o.ok || (kind === 'alert' ? 'OK' : kind === 'confirm' ? 'Confirmer' : 'Valider');
      back.innerHTML =
        '<div class="ui-dlg' + (o.danger ? ' ui-danger' : '') + '" role="' + (kind === 'alert' ? 'alertdialog' : 'dialog') + '" aria-modal="true" aria-labelledby="uiDlgT" aria-describedby="uiDlgM">' +
          '<h2 class="ui-dlg-t" id="uiDlgT">' + esc(o.title || (o.danger ? 'Attention' : kind === 'alert' ? 'Information' : kind === 'confirm' ? 'Confirmation' : 'Saisie')) + '</h2>' +
          '<div class="ui-dlg-m" id="uiDlgM">' + body(msg, o) + '</div>' +
          (isPrompt ? '<input class="ui-dlg-in" type="' + esc(o.type || 'text') + '" autocomplete="off" spellcheck="false"' +
            (o.placeholder ? ' placeholder="' + esc(o.placeholder) + '"' : '') + (o.readonly ? ' readonly' : '') + '>' : '') +
          '<div class="ui-dlg-b">' +
            (kind === 'alert' || o.noCancel ? '' : '<button type="button" class="ui-btn" data-r="cancel">' + esc(o.cancel || 'Annuler') + '</button>') +
            '<button type="button" class="ui-btn ui-ok' + (o.danger ? ' ui-btn-danger' : '') + '" data-r="ok">' + esc(okLbl) + '</button>' +
          '</div>' +
        '</div>';
      const prevFocus = D.activeElement;
      D.body.appendChild(back);
      const dlg = back.querySelector('.ui-dlg'), inp = back.querySelector('.ui-dlg-in'), okBtn = back.querySelector('[data-r="ok"]');
      if (inp) inp.value = o.value != null ? String(o.value) : '';
      const valid = () => !o.require || (inp && inp.value.trim() === o.require);
      const sync = () => { okBtn.disabled = !valid(); };
      if (inp) { inp.addEventListener('input', sync); sync(); }
      const done = ok => {
        if (ok && !valid()) return;
        D.removeEventListener('keydown', onKey, true);
        back.remove();
        try { if (prevFocus && prevFocus.focus && prevFocus.isConnected) prevFocus.focus(); } catch (e) {}
        if (kind === 'alert') resolve();
        else if (kind === 'confirm') resolve(!!ok);
        else resolve(ok ? inp.value : null);
      };
      back.addEventListener('click', e => {
        const b = e.target.closest('[data-r]');
        if (b) { done(b.dataset.r === 'ok'); return; }
        if (e.target === back && !o.danger) done(kind === 'alert');
      });
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(kind === 'alert'); return; }
        if (e.key === 'Enter' && (e.target === inp || kind !== 'prompt') && !(e.target && e.target.dataset && e.target.dataset.r === 'cancel')) { e.preventDefault(); e.stopPropagation(); done(true); return; }
        if (e.key === 'Tab') {   // focus piégé dans la fenêtre
          const f = Array.from(dlg.querySelectorAll('input,button:not([disabled])'));
          if (!f.length) return;
          const i = f.indexOf(D.activeElement);
          if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
        }
        // Les autres touches (← → du replay…) ne doivent pas traverser la fenêtre.
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.stopPropagation();
      }
      D.addEventListener('keydown', onKey, true);
      // Action destructive : focus sur Annuler (jamais sur le bouton qui détruit).
      const first = inp || (o.danger ? back.querySelector('[data-r="cancel"]') : null) || okBtn;
      setTimeout(() => { try { first.focus(); if (inp && o.select !== false) inp.select(); } catch (e) {} }, 0);
    });
    const p = queue.then(run, run);
    queue = p.then(() => {}, () => {});
    return p;
  }

  root.UI = {
    alert: (msg, o) => open('alert', msg, o),
    confirm: (msg, o) => open('confirm', msg, o),
    prompt: (msg, o) => open('prompt', msg, o)
  };
})(typeof window !== 'undefined' ? window : globalThis);
