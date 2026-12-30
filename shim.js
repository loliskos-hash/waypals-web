/* Verbindet die App mit Firebase (Google-Login + Firestore). Ohne Konfiguration läuft die App lokal auf dem Gerät. */
(function () {
  var cfg = window.FIREBASE_CONFIG, fb = window.firebase;
  var configured = !!(cfg && cfg.apiKey && cfg.apiKey.indexOf('DEIN') !== 0 && fb);
  var de = false; try { var pl = JSON.parse(localStorage.getItem('waypals-pref') || '{}'); de = pl.lang === 'de'; } catch (e) {}
  // Anmeldebildschirm in der App-Sprache: L() aus index.html (I18N), solange die noch nicht da ist Deutsch/Englisch
  var T = function (a, b) { var u = window.WAYPALS_UI; return u ? u.L(a, b) : de ? a : b };
  var LOCALKEY = 'waypals-localmode';
  var resolveReady, ready = new Promise(function (r) { resolveReady = r });
  var auth, fs, user;

  function lsGet(k) { try { return localStorage.getItem(k) } catch (e) { return null } }
  function lsSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch (e) {} }

  function wrapDoc(ref) {
    return {
      get: function () { return ref.get().then(function (s) { return { id: s.id, exists: s.exists, data: function () { return s.data() } } }) },
      set: function (d) { return ref.set(d) },
      update: function (d) { return ref.update(d) },
      delete: function () { return ref.delete() },
      onSnapshot: function (a, b, c) { return (a && typeof a === 'object') ? ref.onSnapshot(a, b, c) : ref.onSnapshot(a, b) }
    };
  }
  function wrapCol(ref) {
    return {
      doc: function (id) { return wrapDoc(ref.doc(id)) },
      onSnapshot: function (a, b, c) { return (a && typeof a === 'object') ? ref.onSnapshot(a, b, c) : ref.onSnapshot(a, b) },
      get: function () { return ref.get() },
      where: function (f, op, v) { return wrapCol(ref.where(f, op, v)) }
    };
  }
  var dbApi = {
    collection: function (p) { return wrapCol(fs.collection(p)) },
    doc: function (p) { return wrapDoc(fs.doc(p)) },
    tx: function (fn) { return fs.runTransaction(function (t) { return fn(t, function (p) { return fs.doc(p) }) }) }
  };

  // In-App-Browser (Instagram, Facebook, Messenger, TikTok, Snapchat, LINE): Google sperrt dort die Anmeldung.
  var inApp = /Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|musical_ly|Bytedance|TikTok|Snapchat|Line\//i.test(navigator.userAgent || '');
  var iosDev = /iPhone|iPad|iPod/.test(navigator.userAgent || '');
  // iPhone-App (Capacitor-Hülle aus dem App Store): native Anmeldung, Teilen und Vibration über die eingebauten Plugins
  var CAP = window.Capacitor, natApp = !!(CAP && CAP.isNativePlatform && CAP.isNativePlatform());
  var NP = natApp && CAP.Plugins || {};
  var FA = NP.FirebaseAuthentication || null;
  var standalone = !!(natApp || navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches));
  window.WAYPALS_NATIVE = natApp ? { push: NP.FirebaseMessaging || null } : null;
  if (natApp) {
    try {
      if (NP.Share) {
        var webShare = navigator.share ? navigator.share.bind(navigator) : null;
        navigator.share = function (d) {
          d = d || {};
          if (d.files && d.files.length) return webShare ? webShare(d) : Promise.reject(new Error('files'));
          return NP.Share.share({ title: d.title, text: d.text, url: d.url, dialogTitle: d.title }).catch(function (e) {
            var err = new Error('cancel'); err.name = 'AbortError'; throw err;
          });
        };
      }
      if (NP.Haptics) navigator.vibrate = function (p) {
        var strong = Array.isArray(p) ? p.length > 2 : (+p || 0) > 40;
        NP.Haptics.impact({ style: strong ? 'HEAVY' : 'LIGHT' }).catch(function () {});
        return true;
      };
    } catch (e) {}
  }
  // Einladungslink (#w-i…): Gäste tragen sich ohne Konto ein, also kein Anmeldebildschirm davor.
  // Ausnahme: Gast hat im Formular „Anmelden“ getippt.
  var wantLogin = false; try { wantLogin = sessionStorage.getItem('waypals-wantlogin') === '1'; sessionStorage.removeItem('waypals-wantlogin') } catch (e) {}
  var startHref = location.href;
  var codeLink = /w-[pc][A-Za-z0-9_-]{8,}/.test(location.hash || '');
  // Antwort-Links (#w-p…) zeigen die Antwort auch ohne Anmeldung; anmelden lässt sich dann im Fenster selbst
  var guestLink = !wantLogin && /w-[ipc][A-Za-z0-9_-]{8,}/.test(location.hash || '');

  // Anmeldung per E-Mail-Link (ohne Passwort): Adresse merken, damit der Link auf diesem Gerät ohne Rückfrage anmeldet
  var EMAILKEY = 'waypals-signin-email', HASHKEY = 'waypals-signin-hash', LINKKEY = 'waypals-addmail', LINKRES = 'waypals-addmail-result';
  var LASTKEY = 'waypals-lastlogin';
  function lastLogin() { try { var v = JSON.parse(lsGet(LASTKEY) || 'null'); return v && v.m ? v : null } catch (e) { return null } }
  function shortMail(m) { var p = String(m || '').split('@'); return p.length === 2 ? p[0].slice(0, p[0].length > 3 ? 3 : 1) + '…@' + p[1] : '' }
  // Merkt nur auf diesem Gerät, womit man angemeldet ist (bleibt nach dem Abmelden, verschwindet mit „Konto löschen“)
  function rememberLogin(u) {
    var names = { 'google.com': 'google', 'apple.com': 'apple', password: 'mail', emailLink: 'mail' };
    function save(p) {
      var d = (u.providerData || []).filter(function (x) { return x.providerId === p })[0];
      if (names[p] && auth.currentUser) lsSet(LASTKEY, JSON.stringify({ m: names[p], a: shortMail((d && d.email) || u.email) }));
    }
    var first = ((u.providerData || [])[0] || {}).providerId;
    if (u.getIdTokenResult) u.getIdTokenResult().then(function (r) { save(r.signInProvider) }, function () { save(first) }); else save(first);
  }
  function methodName(m) { return m === 'google' ? 'Google' : m === 'apple' ? 'Apple' : T('E-Mail-Link', 'email link') }

  var CSS = '#wp-login{position:fixed;inset:0;z-index:100002;display:flex;overflow:auto;padding:16px;box-sizing:border-box;background:var(--paper,#FFF8EE);color:var(--ink,#2D2A3E);font-family:var(--f-ui,system-ui),sans-serif;text-align:center}' +
    '#wp-login canvas{position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none}' +
    '#wp-login .wpwrap{position:relative;margin:auto;width:100%;max-width:360px;display:grid;grid-template-columns:minmax(0,1fr);gap:12px}' +
    '#wp-login .wphero{display:grid;gap:6px;justify-items:center;padding-top:clamp(8px,6vh,80px);text-shadow:0 0 8px var(--paper,#FFF8EE),0 0 3px var(--paper,#FFF8EE),0 0 14px var(--paper,#FFF8EE)}' +
    '@media (max-height:600px){#wp-login .wphero{padding-top:0}#wp-login .wphero img{width:44px;height:44px}}' +
    '#wp-login .wpcard{display:grid;grid-template-columns:minmax(0,1fr);gap:11px;padding:18px 16px;border-radius:26px;border:1px solid var(--line,#EADFCF);background:var(--sheet,#fff);box-shadow:0 18px 50px rgba(20,16,40,.22)}' +
    '@supports (background:color-mix(in srgb,red 50%,blue)){#wp-login .wpcard{background:color-mix(in srgb,var(--sheet,#fff) 90%,transparent)}}' +
    '#wp-login h1{margin:0;font:700 40px/1 var(--f-serif,Georgia),serif}' +
    '#wp-login p,#wp-login small{margin:0}#wp-login .wpm{color:var(--muted,#6F6A85)}' +
    '#wp-login button{position:relative;width:100%;min-height:48px;box-sizing:border-box;padding:12px;border-radius:14px;border:1.5px solid var(--line,#EADFCF);background:var(--sheet,#fff);color:var(--ink,#2D2A3E);font:600 15px var(--f-ui,system-ui),sans-serif;cursor:pointer}' +
    '#wp-login button.wppri{border-color:var(--pen,#0B7F78);background:var(--pen,#0B7F78);color:var(--on-pen,#fff);font-weight:700}' +
    '#wp-login button.wpapple{background:#000;border-color:#000;color:#fff;display:flex;align-items:center;justify-content:center;gap:8px}' +
    '#wp-login button.wpout{border-color:var(--pen,#0B7F78);color:var(--pen,#0B7F78)}' +
    '#wp-login button.wpquiet{border:0;background:none;color:var(--muted,#6F6A85);font-weight:500;min-height:40px}' +
    '#wp-login input{width:100%;box-sizing:border-box;padding:13px 14px;border-radius:14px;border:1.5px solid var(--line,#EADFCF);background:var(--paper,#fff);color:var(--ink,#2D2A3E);font:500 16px var(--f-ui,system-ui),sans-serif}' +
    '#wp-login .wpnote{padding:10px 12px;border-radius:12px;background:#FFF1C9;color:#2D2A3E;font-size:14px}' +
    '#wp-login .wpok{background:#E3F4F1}' +
    '#wp-login .wpbadge{position:absolute;right:10px;top:-9px;padding:2px 9px;border-radius:999px;background:#FFD84D;color:#2D2A3E;font:700 11px/1.5 var(--f-ui,system-ui),sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.2);white-space:nowrap}' +
    '#wp-login .wpwho{margin-top:-6px;font-size:12px;color:var(--muted,#6F6A85);overflow-wrap:anywhere}' +
    '#wp-login .wpwarn{display:grid;gap:10px;padding:14px;border-radius:16px;border:2px solid #E0A800;background:var(--paper,#FFF8EE);font-size:14px}' +
    '#wp-login [hidden]{display:none!important}';

  // Hintergrund: drehende Weltkugel mit den Küstenlinien der App und zwei Brieftauben. Bei „weniger Bewegung“ steht alles still.
  function globe(o) {
    var cv = document.createElement('canvas'); cv.setAttribute('aria-hidden', 'true');
    var g = cv.getContext && cv.getContext('2d'); if (!g) return;
    o.insertBefore(cv, o.firstChild);
    var still = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    var rings = null, W = 0, H = 0, last = -1e9, D = Math.PI / 180, TILT = 24 * D, ST = Math.sin(TILT), CT = Math.cos(TILT);
    var birds = ['sprites/0-2f.webp?v=54', 'sprites/5-3f.webp?v=54'].map(function (src) { var i = new Image(); i.onload = function () { last = -1e9; if (still) draw(0) }; i.src = src; return i });
    function load() {
      var ui = window.WAYPALS_UI; if (!ui || !ui.GEO) return;
      rings = [];
      ui.GEO.c.forEach(function (c) {
        c[1].forEach(function (a) {
          if (a.length < 16) return; // winzige Inseln sieht man hier nicht
          var n = a.length / 2, x = 0, y = 0, p = new Float32Array(n * 3), i;
          for (i = 0; i < n; i++) { x += a[2 * i]; y += a[2 * i + 1]; var la = y / 100 * D; p[3 * i] = x / 100 * D; p[3 * i + 1] = Math.sin(la); p[3 * i + 2] = Math.cos(la) }
          rings.push(p);
        });
      });
    }
    function draw(t) {
      var w = o.clientWidth, h = o.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      if (w !== W || h !== H) { W = w; H = h; cv.width = w * dpr; cv.height = h * dpr }
      if (!rings) load();
      var cs = getComputedStyle(o), pen = cs.getPropertyValue('--pen').trim() || '#0B7F78';
      var small = w < 640, r = small ? Math.min(w * .7, h * .42) : Math.min(h * .47, w * .4), cx = w / 2, cy = small ? r * .9 : h / 2, rot = (-15 + t / 1000 * 3) * D;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      g.fillStyle = g.strokeStyle = pen;
      g.globalAlpha = .12; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fill();
      g.globalAlpha = .35; g.lineWidth = 1.5; g.stroke();
      function path(n, at) {
        var pen0 = false, i;
        for (i = 0; i < n; i++) {
          var q = at(i), dl = q[0] - rot, sl = q[1], cl = q[2], z = ST * sl + CT * cl * Math.cos(dl);
          if (z < 0) { pen0 = false; continue }
          var px = cx + r * cl * Math.sin(dl), py = cy - r * (CT * sl - ST * cl * Math.cos(dl));
          if (pen0) g.lineTo(px, py); else g.moveTo(px, py);
          pen0 = true;
        }
      }
      g.globalAlpha = .16; g.lineWidth = 1; g.beginPath();
      var k, j;
      for (k = -60; k <= 60; k += 30) path(73, function (i) { return [(i * 5 - 180) * D, Math.sin(k * D), Math.cos(k * D)] });
      for (j = 0; j < 360; j += 30) path(35, function (i) { var la = (i * 5 - 85) * D; return [j * D, Math.sin(la), Math.cos(la)] });
      g.stroke();
      if (rings) {
        g.globalAlpha = .55; g.lineWidth = 1.1; g.beginPath();
        rings.forEach(function (p) { path(p.length / 3 + 1, function (i) { var m = (i * 3) % p.length; return [p[m], p[m + 1], p[m + 2]] }) });
        g.stroke();
      }
      // Zwei Tauben ziehen auf gestrichelten Routen um die Kugel
      birds.forEach(function (img, n) {
        var rx = Math.min(r * 1.12, w / 2 - 26), ry = r * (n ? .3 : .36), tilt = (n ? 24 : -18) * D, oy = cy + (n ? (small ? r * .36 : r * .6) : -r * .66);
        function pt(a) { var x = rx * Math.cos(a), y = ry * Math.sin(a); return [cx + x * Math.cos(tilt) - y * Math.sin(tilt), oy + x * Math.sin(tilt) + y * Math.cos(tilt)] }
        g.globalAlpha = .4; g.lineWidth = 1.5; g.setLineDash([3, 8]); g.beginPath();
        for (var i = 0; i <= 60; i++) { var p = pt(i / 60 * 6.2832); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]) }
        g.stroke(); g.setLineDash([]);
        if (!img.complete || !img.naturalWidth) return;
        var a = (n ? 4.2 : 1.25) + (n ? -1 : 1) * t / 1000 * .22, A = pt(a), B = pt(a + (n ? -.02 : .02)), fw = img.naturalWidth / 12;
        g.save(); g.globalAlpha = 1; g.translate(A[0], A[1]); g.rotate(Math.atan2(B[1] - A[1], B[0] - A[0]) + Math.PI / 2);
        g.drawImage(img, Math.floor(t / 90 + n * 5) % 12 * fw, 0, fw, img.naturalHeight, -28, -35, 56, 70);
        g.restore();
      });
      g.globalAlpha = 1;
    }
    var t0 = null;
    function loop(now) {
      if (!o.isConnected) return;
      if (t0 === null) t0 = now;
      if (now - last >= 40) { last = now; if (!still) draw(now - t0); else if (!rings || o.clientWidth !== W || o.clientHeight !== H) draw(0) }
      requestAnimationFrame(loop);
    }
    draw(0); requestAnimationFrame(loop);
  }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] }) }
  function okMail(m) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m) }
  function linkErr(e) {
    var c = e && e.code || '';
    if (c === 'auth/invalid-email') return T('Diese E-Mail-Adresse stimmt nicht. Bitte prüfe sie.', 'This email address is not valid. Please check it.');
    if (c === 'auth/invalid-action-code' || c === 'auth/expired-action-code') return T('Dieser Anmeldelink ist abgelaufen oder wurde schon benutzt. Fordere einfach einen neuen an.', 'This sign-in link has expired or was already used. Just request a new one.');
    if (c === 'auth/too-many-requests' || c === 'auth/quota-exceeded') return T('Gerade wurden zu viele Links verschickt. Bitte versuche es später nochmal oder melde dich mit Google an.', 'Too many links were sent just now. Please try again later or sign in with Google.');
    if (c === 'auth/network-request-failed') return T('Keine Verbindung. Bitte prüfe dein Internet.', 'No connection. Please check your internet.');
    return T('Das hat nicht geklappt. Bitte nochmal versuchen.', 'That did not work. Please try again.') + (c ? ' (' + c.replace('auth/', '') + ')' : '');
  }
  function cleanUrl() {
    var h = lsGet(HASHKEY) || ''; lsSet(HASHKEY, null);
    try { history.replaceState(null, '', location.pathname + h) } catch (e) {}
    if (h) setTimeout(function () { try { window.dispatchEvent(new HashChangeEvent('hashchange')) } catch (e) {} }, 1200);
  }
  function sendLink(mail) {
    lsSet(EMAILKEY, mail);
    if (location.hash) lsSet(HASHKEY, location.hash);
    return auth.sendSignInLinkToEmail(mail, { url: location.origin + location.pathname, handleCodeInApp: true });
  }
  function signInLink(mail, href) {
    return auth.signInWithEmailLink(mail, href).then(function (r) { lsSet(EMAILKEY, null); return r });
  }
  function shell(inner) {
    if (!document.getElementById('wp-css')) { var st = document.createElement('style'); st.id = 'wp-css'; st.textContent = CSS; document.head.appendChild(st) }
    var o = document.createElement('div');
    o.id = 'wp-login';
    o.setAttribute('role', 'dialog');
    o.setAttribute('aria-label', 'Waypals');
    o.innerHTML = '<div class="wpwrap"><div class="wphero">' +
      '<img src="icons/icon-192.png" alt="" width="60" height="60" style="border-radius:15px;box-shadow:0 4px 14px rgba(0,0,0,.2)">' +
      '<h1>Waypals</h1><p>' + T('Dein Freundebuch für unterwegs.', 'Your friend book for the road.') + '</p></div><div class="wpcard">' + inner +
      '<p id="wp-err" style="color:var(--danger,#B3261E)" role="alert"></p>' +
      '<p class="wpm" style="font-size:12px">' + T('Mit der Anmeldung stimmst du der Verarbeitung deiner Daten laut {0} zu.', 'By signing in you agree to the processing of your data as described in our {0}.').replace('{0}', function () { return '<a href="datenschutz.html" style="color:inherit">' + T('Datenschutzerklärung', 'Privacy policy') + '</a>' }) + '</p></div></div>';
    document.body.appendChild(o);
    globe(o);
    return o;
  }

  // Mit Apple anmelden: in der iPhone-App nativ, im Browser nur, wenn in firebase-config.js FIREBASE_APPLE_WEB gesetzt ist
  var appleOk = !!(FA || window.FIREBASE_APPLE_WEB);
  function cancelled(e) {
    var m = String((e && (e.code || e.message)) || '').toLowerCase();
    return /cancel|popup-closed|1001|abort/.test(m);
  }
  function appleSignIn() {
    if (FA) return FA.signInWithApple({ skipNativeAuth: true }).then(function (r) {
      var c = r && r.credential;
      if (!c || !c.idToken) throw { code: 'wp/no-token' };
      var cred = new fb.auth.OAuthProvider('apple.com').credential({ idToken: c.idToken, rawNonce: c.nonce });
      return auth.signInWithCredential(cred).then(function (res) {
        var u = res && res.user, nm = r.user && r.user.displayName;
        if (u && !u.displayName && nm) return u.updateProfile({ displayName: nm }).catch(function () {});
      });
    });
    var p = new fb.auth.OAuthProvider('apple.com'); p.addScope('email'); p.addScope('name');
    return auth.signInWithPopup(p).catch(function (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) return auth.signInWithRedirect(p);
      throw e;
    });
  }

  function loginScreen(errMsg) {
    var last = lastLogin();
    function badge(m) { return last && last.m === m ? '<span class="wpbadge">' + T('Zuletzt benutzt', 'Last used') + '</span>' : '' }
    function who(m) { return last && last.m === m && last.a ? '<p class="wpwho">' + esc(last.a) + '</p>' : '' }
    var o = shell(
      '<p class="wpm">' + T('Melde dich an, damit deine Einträge auf all deinen Geräten da sind.', 'Sign in so your entries are on all your devices.') + '</p>' +
      '<div id="wp-warn" class="wpwarn" role="alertdialog" aria-describedby="wp-warnt" hidden><p id="wp-warnt"></p><button id="wp-back" type="button" class="wppri">' + T('Zurück', 'Back') + '</button><button id="wp-go" type="button">' + T('Trotzdem weiter', 'Continue anyway') + '</button></div>' +
      '<div id="wp-main" style="display:grid;grid-template-columns:minmax(0,1fr);gap:12px">' +
      '<div id="wp-mail-box" style="display:grid;gap:10px">' +
        '<input id="wp-mail" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="' + T('Deine E-Mail-Adresse', 'Your email address') + '" value="' + esc(lsGet(EMAILKEY) || '') + '">' +
        '<button id="wp-m" type="button" class="wppri"><span>' + T('Anmeldelink per E-Mail schicken', 'Email me a sign-in link') + '</span>' + badge('mail') + '</button>' + who('mail') +
        '<small class="wpm">' + T('Ohne Passwort: Du bekommst eine E-Mail mit einem Link, ein Tipp darauf meldet dich an.', 'No password: you get an email with a link, one tap on it signs you in.') + '</small>' +
      '</div>' +
      '<div id="wp-sent" hidden style="display:grid;gap:10px"></div>' +
      '<div class="wpm" style="display:flex;align-items:center;gap:10px;font-size:13px"><i style="flex:1;height:1px;background:var(--line,#EADFCF)"></i>' + T('oder', 'or') + '<i style="flex:1;height:1px;background:var(--line,#EADFCF)"></i></div>' +
      (appleOk ? '<button id="wp-a" type="button" class="wpapple"><svg width="16" height="19" viewBox="0 0 814 1000" aria-hidden="true"><path fill="#fff" d="M788 340c-6 4-108 62-108 190 0 149 131 201 135 203-1 3-21 72-69 142-43 62-88 124-156 124s-86-40-165-40c-77 0-104 41-166 41s-106-57-156-127C45 791 0 666 0 548c0-191 124-292 246-292 65 0 119 43 160 43 39 0 100-45 174-45 28 0 130 3 197 99zM554 159c31-36 53-87 53-138 0-7-1-14-2-20-50 2-110 34-146 75-28 32-55 83-55 135 0 8 1 16 2 18 3 1 9 2 14 2 45 0 102-30 134-72z"/></svg>' + T('Mit Apple anmelden', 'Sign in with Apple') + badge('apple') + '</button>' + who('apple') : '') +
      '<button id="wp-g" type="button">' + T('Mit Google anmelden', 'Sign in with Google') + badge('google') + '</button>' + who('google') +
      (inApp ? '<p class="wpnote">' + T('Google erlaubt die Anmeldung nicht im Browser dieser App. Nimm den E-Mail-Link oben, oder tippe oben rechts auf ••• und wähle „' + (iosDev ? 'In Safari öffnen' : 'Im Browser öffnen') + '“.', 'Google does not allow signing in inside this app\'s browser. Use the email link above, or tap ••• at the top right and choose “' + (iosDev ? 'Open in Safari' : 'Open in browser') + '”.') + '</p>' : '') +
      ((inApp || (iosDev && !standalone)) && codeLink ? '<p style="font-size:14px">' + T('' + (iosDev ? 'Du hast Waypals als App auf dem iPhone? Das iPhone öffnet Links nicht in dieser App. ' : '') + 'Kopiere den Link, öffne Waypals und füge ihn bei + → „Code oder Link einfügen“ ein.', (iosDev ? 'Using the Waypals app on your iPhone? The iPhone does not open links in that app. ' : '') + 'Copy the link, open Waypals and paste it under + → “Paste code or link”.') + '</p><button id="wp-c" type="button" class="wpout">' + T('Link kopieren', 'Copy link') + '</button>' : '') +
      '<button id="wp-l" type="button" class="wpquiet">' + T('Erstmal nur umschauen', 'Just look around first') + '</button><p class="wpnote">' + T('Ohne Anmeldung wird nichts gesichert.', 'Without signing in, nothing is backed up.') + '</p></div>'
    );
    // Anderer Weg als zuletzt: kurz warnen (nicht sperren), sonst landet man leicht in einem neuen, leeren Konto
    var warn = o.querySelector('#wp-warn'), main = o.querySelector('#wp-main'), pending = null, from = null;
    function guard(method, go) {
      if (!last || last.m === method) return go();
      pending = go; from = document.activeElement;
      o.querySelector('#wp-warnt').textContent = T('Zuletzt hast du dich hier so angemeldet: {0}. Mit einem anderen Weg kann ein anderes, leeres Konto entstehen.', 'Last time you signed in here with: {0}. Another way can open a different, empty account.').replace('{0}', methodName(last.m) + (last.a ? ' (' + last.a + ')' : ''));
      main.hidden = true; warn.hidden = false; err.textContent = ''; o.querySelector('#wp-back').focus(); warn.scrollIntoView({ block: 'nearest' });
    }
    function closeWarn() { warn.hidden = true; main.hidden = false }
    o.querySelector('#wp-back').onclick = function () { closeWarn(); pending = null; if (from && from.focus) from.focus() };
    o.querySelector('#wp-go').onclick = function () { closeWarn(); var go = pending; pending = null; if (go) go() };
    var err = o.querySelector('#wp-err');
    if (errMsg) err.textContent = errMsg;
    var ab = o.querySelector('#wp-a');
    if (ab) ab.onclick = function () { guard('apple', function () {
      err.textContent = '';
      appleSignIn().catch(function (e) {
        if (cancelled(e)) return;
        err.textContent = T('Anmeldung mit Apple hat nicht geklappt. Bitte nochmal versuchen.', 'Sign in with Apple did not work. Please try again.');
      });
    }) };
    o.querySelector('#wp-g').onclick = function () { guard('google', function () {
      if (FA) {
        err.textContent = '';
        FA.signInWithGoogle({ skipNativeAuth: true }).then(function (r) {
          var c = r && r.credential;
          if (!c || !c.idToken) throw { code: 'wp/no-token' };
          return auth.signInWithCredential(fb.auth.GoogleAuthProvider.credential(c.idToken, c.accessToken || null));
        }).catch(function (e) {
          if (cancelled(e)) return;
          err.textContent = T('Anmeldung mit Google hat nicht geklappt. Bitte nochmal versuchen.', 'Google sign-in did not work. Please try again.');
        });
        return;
      }
      var p = new fb.auth.GoogleAuthProvider();
      auth.signInWithPopup(p).catch(function (e) {
        if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) return auth.signInWithRedirect(p);
        if (e && (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request')) return;
        err.textContent = inApp ? T('Google-Anmeldung ist hier nicht möglich. Nimm den E-Mail-Link oder öffne die Seite im Browser (••• oben rechts).', 'Google sign-in is not possible here. Use the email link or open the page in your browser (••• at the top right).') : T('Anmeldung fehlgeschlagen. Bitte nochmal versuchen.', 'Sign-in failed. Please try again.');
      });
    }) };
    var mi = o.querySelector('#wp-mail'), mb = o.querySelector('#wp-m'), box = o.querySelector('#wp-mail-box'), sent = o.querySelector('#wp-sent');
    function showSent(mail) {
      box.hidden = true; sent.hidden = false;
      sent.innerHTML = '<p class="wpnote wpok">' + T('Fast geschafft! Wir haben einen Anmeldelink an {0} geschickt. Öffne die E-Mail und tippe auf den Link. Schau auch im Spam-Ordner nach.', 'Almost there! We sent a sign-in link to {0}. Open the email and tap the link. Check your spam folder too.').replace('{0}', function () { return '<b>' + esc(mail) + '</b>' }) + '</p>' +
        (standalone ? '<small class="wpm">' + T('Öffnet der Link Waypals im Browser statt hier in der App? Dann halte den Link in der E-Mail gedrückt, kopiere ihn und füge ihn hier ein:', 'Does the link open Waypals in the browser instead of this app? Then press and hold the link in the email, copy it and paste it here:') + '</small>' +
          '<input id="wp-paste" type="url" autocapitalize="off" spellcheck="false" placeholder="' + T('Link aus der E-Mail einfügen', 'Paste the link from the email') + '"><button id="wp-pgo" type="button" class="wppri">' + T('Anmelden', 'Sign in') + '</button>' : '') +
        '<button id="wp-again" type="button">' + T('Andere Adresse oder neuen Link', 'Other address or new link') + '</button>';
      sent.querySelector('#wp-again').onclick = function () { sent.hidden = true; box.hidden = false; err.textContent = ''; mb.disabled = false; mi.focus() };
      var pg = sent.querySelector('#wp-pgo');
      if (pg) pg.onclick = function () {
        var v = (sent.querySelector('#wp-paste').value || '').trim();
        if (!auth.isSignInWithEmailLink(v)) { err.textContent = T('Das ist kein Anmeldelink. Kopiere den ganzen Link aus der E-Mail.', 'That is not a sign-in link. Copy the whole link from the email.'); return }
        pg.disabled = true; err.textContent = '';
        signInLink(mail, v).catch(function (e) { pg.disabled = false; err.textContent = linkErr(e) });
      };
    }
    var ml = mb.querySelector('span');
    mb.onclick = function () {
      var mail = (mi.value || '').trim();
      if (!okMail(mail)) { err.textContent = T('Bitte gib deine E-Mail-Adresse ein.', 'Please enter your email address.'); mi.focus(); return }
      guard('mail', function () {
        mb.disabled = true; err.textContent = ''; ml.textContent = T('Wird geschickt …', 'Sending …');
        sendLink(mail).then(function () { showSent(mail) }, function (e) { err.textContent = linkErr(e) }).then(function () { mb.disabled = false; ml.textContent = T('Anmeldelink per E-Mail schicken', 'Email me a sign-in link') });
      });
    };
    mi.onkeydown = function (e) { if (e.key === 'Enter') mb.onclick() };
    var cb = o.querySelector('#wp-c');
    if (cb) cb.onclick = function () {
      var url = startHref, done = function () { cb.textContent = T('Kopiert ✓', 'Copied ✓') };
      try { navigator.clipboard.writeText(url).then(done, function () { window.prompt('', url) }) } catch (e) { window.prompt('', url) }
    };
    o.querySelector('#wp-l').onclick = function () { lsSet(LOCALKEY, '1'); window.WAYPALS_AUTH = null; o.remove(); overlay = null; resolveReady(null) };
    return o;
  }

  // Link aus der E-Mail wurde geöffnet, aber die Adresse ist auf diesem Gerät/Browser nicht bekannt (anderes Gerät, App-Browser, Home-Bildschirm-App)
  function confirmScreen(href, done) {
    var o = shell(
      '<p class="wpm">' + T('Fast angemeldet. Gib zur Sicherheit nochmal die E-Mail-Adresse ein, an die der Link ging.', 'Almost signed in. For safety, enter the email address the link was sent to.') + '</p>' +
      '<input id="wp-mail" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="' + T('Deine E-Mail-Adresse', 'Your email address') + '">' +
      '<button id="wp-m" type="button" class="wppri">' + T('Hier anmelden', 'Sign in here') + '</button>' +
      (iosDev && !standalone ? '<p class="wpnote">' + T('Du nutzt Waypals als App (Home-Bildschirm oder App Store)? Dann tippe hier nicht auf Anmelden, sondern kopiere den Link und füge ihn in der App ein.', 'Using the Waypals app (home screen or App Store)? Then do not sign in here: copy the link and paste it in the app.') + '</p><button id="wp-c" type="button" class="wpout">' + T('Link kopieren', 'Copy link') + '</button>' : '') +
      '<button id="wp-x" type="button" class="wpquiet">' + T('Abbrechen', 'Cancel') + '</button>'
    );
    var err = o.querySelector('#wp-err'), mi = o.querySelector('#wp-mail'), mb = o.querySelector('#wp-m');
    mb.onclick = function () {
      var mail = (mi.value || '').trim();
      if (!okMail(mail)) { err.textContent = T('Bitte gib deine E-Mail-Adresse ein.', 'Please enter your email address.'); return }
      mb.disabled = true; err.textContent = '';
      signInLink(mail, href).then(function () { o.remove(); done(null) }, function (e) {
        mb.disabled = false;
        if (e && (e.code === 'auth/invalid-action-code' || e.code === 'auth/expired-action-code')) { o.remove(); done(linkErr(e)) } else err.textContent = linkErr(e);
      });
    };
    mi.onkeydown = function (e) { if (e.key === 'Enter') mb.onclick() };
    var cb = o.querySelector('#wp-c');
    if (cb) cb.onclick = function () { try { navigator.clipboard.writeText(href).then(function () { cb.textContent = T('Kopiert ✓', 'Copied ✓') }, function () { window.prompt('', href) }) } catch (e) { window.prompt('', href) } };
    o.querySelector('#wp-x').onclick = function () { o.remove(); done(null) };
  }

  function deleteAccount() {
    var uid = user.uid;
    try { localStorage.removeItem('wegmarken-post-v1'); localStorage.removeItem('wegmarken-v1'); localStorage.removeItem('wegmarken-owner'); localStorage.removeItem('waypals-offacc'); localStorage.removeItem(LOCALKEY) } catch (e) {}
    function wipe(colPath) {
      return fs.collection(colPath).get().then(function (s) {
        return Promise.all(s.docs.map(function (d) { return d.ref.delete() }));
      });
    }
    return wipe('data/users/' + uid)
      .then(function () { return fs.doc('pals/' + uid).delete().catch(function () {}) })
      .then(function () { return fs.collection('quests').where('from', '==', uid).get().then(function (s) { return Promise.all(s.docs.map(function (d) { return d.ref.delete() })) }).catch(function () {}) })
      .then(function () { return fs.collection('quests').where('to', '==', uid).get().then(function (s) { return Promise.all(s.docs.map(function (d) { return d.ref.delete() })) }).catch(function () {}) })
      .then(function () { return fs.collection('usernames').where('uid', '==', uid).get().then(function (s) { return Promise.all(s.docs.map(function (d) { var o = {}; o[uid] = fb.firestore.FieldValue.delete(); return fs.doc('namefind/' + d.id.slice(0, 3)).set(o, { merge: true }).catch(function () {}).then(function () { return d.ref.delete() }) })) }).catch(function () {}) })
      .then(function () { return Promise.all(['from', 'to'].map(function (k) { return fs.collection('friendRequests').where(k, '==', uid).get().then(function (s) { return Promise.all(s.docs.map(function (d) { return d.ref.delete() })) }).catch(function () {}) })) })
      .then(function () { return Promise.all(['from', 'to'].map(function (k) { return fs.collection('trades').where(k, '==', uid).get().then(function (s) { return Promise.all(s.docs.map(function (d) { return d.ref.delete() })) }).catch(function () {}) })) })
      // Tauben: selbst gesammelte löschen, eingetauschte freigeben (niemand besitzt sie mehr, der frühere Besitzer bekommt sie nicht zurück)
      .then(function () { return fs.collection('birds').where('owner', '==', uid).get().then(function (s) { return Promise.all(s.docs.map(function (d) { return d.data().by === uid ? d.ref.delete() : d.ref.update({ owner: '', at: fb.firestore.FieldValue.serverTimestamp() }) })) }).catch(function () {}) })
      .then(function () { return fs.doc('blocks/' + uid).delete().catch(function () {}) })
      .then(function () { return fs.doc('push/' + uid).delete().catch(function () {}) })
      // Suchzähler: letzte Suche leeren; der Zähler selbst bleibt (sonst ließe sich das Tageslimit umgehen)
      .then(function () { return fs.doc('searches/' + uid).update({ p: '', at: fb.firestore.FieldValue.serverTimestamp() }).catch(function () {}) })
      .then(function () { return user.delete() })
      .then(function () { try { localStorage.clear() } catch (e) {} try { indexedDB.deleteDatabase('waypals-voice') } catch (e) {} setTimeout(function () { location.reload() }, 800) });
  }

  function whenReady(f) { document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', f) : f() }

  if (!configured) {
    window.claude = { use: function () { return Promise.resolve(null) } };
  } else {
    fb.initializeApp(cfg);
    auth = fb.auth(); fs = fb.firestore();
    try { fs.enablePersistence({ synchronizeTabs: true }).catch(function () {}) } catch (e) {}
    try { var pl2 = JSON.parse(localStorage.getItem('waypals-pref') || '{}'); auth.languageCode = pl2.lang || (navigator.language || 'en').slice(0, 2) } catch (e) {}
    var overlay = null, pendingErr = null;
    function onUser(u) {
      if (u) {
        user = u; lsSet(LOCALKEY, null); rememberLogin(u);
        window.WAYPALS_AUTH = {
          email: u.email, name: u.displayName,
          created: Date.parse((u.metadata || {}).creationTime || '') || 0,
          signOut: function () { auth.signOut().then(function () { location.reload() }) },
          deleteAccount: deleteAccount,
          emails: (u.providerData || []).map(function (p) { return p.email }).filter(Boolean).filter(function (m, i, a) { return a.indexOf(m) === i }),
          // Weitere E-Mail-Adresse an dasselbe Konto hängen (gleiche Konto-ID, alle Daten bleiben)
          addEmail: function (mail) { lsSet(LINKKEY, mail); return auth.sendSignInLinkToEmail(mail, { url: location.origin + location.pathname, handleCodeInApp: true }) },
          finishAddEmail: function (mail, href) {
            if (!auth.isSignInWithEmailLink(href)) return Promise.reject({ code: 'wp/not-link' });
            return auth.currentUser.linkWithCredential(fb.auth.EmailAuthProvider.credentialWithLink(mail, href)).then(function () { lsSet(LINKKEY, null) });
          }
        };
        if (overlay) { overlay.remove(); overlay = null }
        resolveReady(u);
      } else if (!pendingErr && (lsGet(LOCALKEY) || guestLink)) {
        window.WAYPALS_AUTH = null; resolveReady(null);
      } else if (!overlay) {
        var mk = function () { overlay = loginScreen(pendingErr); pendingErr = null };
        whenReady(mk);
      }
    }
    function startAuth(err) { pendingErr = err || null; auth.onAuthStateChanged(onUser) }
    var linkHref = location.href;
    if (auth.isSignInWithEmailLink(linkHref)) {
      // Erst den Link einlösen, dann starten: so springt die App nicht kurz in den Gast-/lokalen Modus
      var mail = lsGet(EMAILKEY);
      var stop = auth.onAuthStateChanged(function (cur) {
        stop();
        // Weitere Adresse hinzufügen: Link im selben Browser geöffnet, dann direkt an das angemeldete Konto hängen
        var lm = lsGet(LINKKEY);
        if (cur && lm) {
          lsSet(LINKKEY, null);
          cur.linkWithCredential(fb.auth.EmailAuthProvider.credentialWithLink(lm, linkHref)).then(function () { lsSet(LINKRES, 'ok') }, function (e) { lsSet(LINKRES, (e && e.code) || 'err') }).then(function () { cleanUrl(); startAuth() });
          return;
        }
        // Schon angemeldet und der Link ist alt oder für dasselbe Konto: Link ignorieren, nichts überschreiben
        if (cur && (!mail || (cur.email || '').toLowerCase() === mail.toLowerCase())) { if (mail) lsSet(EMAILKEY, null); cleanUrl(); startAuth(); return }
        useLink();
      });
    }
    function useLink() {
      var mail = lsGet(EMAILKEY);
      if (mail) signInLink(mail, linkHref).then(function () { cleanUrl(); startAuth() }, function (e) { cleanUrl(); startAuth(linkErr(e)) });
      else {
        var go = function () { confirmScreen(linkHref, function (err) { cleanUrl(); startAuth(err) }) };
        whenReady(go);
      }
    }
    if (!auth.isSignInWithEmailLink(linkHref)) startAuth();
    window.claude = {
      use: function (n) {
        return ready.then(function (u) {
          if (!u) return null;
          if (n === 'db') return dbApi;
          if (n === 'user') return { id: function () { return Promise.resolve(u.uid) }, isOwner: function () { return true } };
          return null;
        });
      }
    };
  }
})();
