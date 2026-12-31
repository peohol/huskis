/* ============================================================
   Huskis — display.js

   Utseendet på DENNE enheten: visningsstørrelsen (70–130 %), om toppmenyen
   skal skjules automatisk, og hvilke snarveier som da står igjen ved ≡.
   Autoritativt: docs/visning.md.

   Søsteren til theme.js, og lastes i <head> av samme grunn: begge valgene
   avgjør layouten, så de må stå der før nettleseren maler første bilde.
   Valgene er ENHETENS, ikke kontoens — ingen `user_metadata`, ingen synk, og
   de overlever utlogging.

   STØRRELSEN er CSS `zoom` på <html>. Den skalerer ALT (piksler, ikoner,
   skygger, faste lag) uten at noen komponent vet om det — men nettleserens
   API-er svarer fortsatt i skjermens piksler, mens stilene appen skriver er i
   appens egne. Ett lag her oversetter derfor mellom de to, så all kode over
   (også dnd-kit i vendor/) ser nøyaktig det den ville sett med nettleserens
   egen sidezoom: et vindu som er `1/skala` så stort, og ÉTT koordinatsystem.

   Laget legges på første gang skalaen er en annen enn 100 %. Den som aldri
   rører innstillingen, kjører på nettleserens egne, uendrede funksjoner.
   ============================================================ */
(function () {
  'use strict';

  var SCALES = [70, 80, 90, 100, 110, 120, 130];
  var DEFAULT_SCALE = 100;
  var SCALE_KEY = 'huskis-scale';
  var AUTOHIDE_KEY = 'huskis-autohide-menu';
  // Snarveiene som kan stå ved ≡ når menyen er skjult (navn → lagringsnøkkel).
  var QUICK_KEYS = { search: 'huskis-quick-search', favorites: 'huskis-quick-favorites' };

  var root = document.documentElement;

  function read(key) {
    try { return localStorage.getItem(key); }
    catch (e) { return null; }             // privat modus / blokkerte nettsteddata
  }
  // → om valget faktisk ble lagret (samme kontrakt som HUSKIS_THEME.setMode).
  function write(key, value) {
    try { localStorage.setItem(key, value); return true; }
    catch (e) { return false; }
  }
  // Bare de sju trinnene er gyldige, skrevet slik appen selv skriver dem.
  function normalizeScale(v) {
    for (var i = 0; i < SCALES.length; i++) {
      if (String(SCALES[i]) === String(v)) return SCALES[i];
    }
    return DEFAULT_SCALE;
  }

  // En nettleser uten `zoom` ville fått koordinatene omregnet uten at noe var
  // skalert. Der er appen alltid 100 %.
  var canScale = !!(window.CSS && CSS.supports && CSS.supports('zoom', '0.5'));
  var scale = canScale ? normalizeScale(read(SCALE_KEY)) : DEFAULT_SCALE;
  var autoHide = read(AUTOHIDE_KEY) === '1';
  var quick = {};
  Object.keys(QUICK_KEYS).forEach(function (name) { quick[name] = read(QUICK_KEYS[name]) === '1'; });

  /* ---------- Koordinatlaget ----------
     `z` er skalaen som gjelder nå, `rectZ` er skalaen `getBoundingClientRect`
     svarer i. Standardisert CSS zoom gir skjermpiksler (rectZ = z); eldre
     motorer deler allerede på zoomen selv (rectZ = 1). Det MÅLES (se
     `measure`), ikke gjettes av nettlesernavnet. */
  var z = 1, rectZ = 1, installed = false;
  var nativeRect = Element.prototype.getBoundingClientRect;

  function patchGetter(proto, name, convert, onlyFor) {
    var d = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!d || !d.get || !d.configurable) return;
    Object.defineProperty(proto, name, {
      configurable: true,
      enumerable: d.enumerable,
      get: function () {
        var v = d.get.call(this);
        return z === 1 || (onlyFor && this !== onlyFor) ? v : convert(v);
      },
      set: d.set && function (v) {
        d.set.call(this, z === 1 || !onlyFor || this !== onlyFor ? v : v * z);
      },
    });
  }
  function patchMethod(obj, name, wrap) {
    var native = obj && obj[name];
    if (typeof native !== 'function') return;
    obj[name] = function () {
      return z === 1 ? native.apply(this, arguments) : wrap.call(this, native, arguments);
    };
  }
  /* Alt rundes til 1/1024 px. Nettleserens egne mål er brøker med toer-potens i
     nevneren, så summer og arealer er eksakte, og dnd-kit sammenligner dem med
     `===`. En delt verdi med full desimalhale ville aldri vært lik. Rektangler
     rundes i KANTENE, så to som deler kant (raden og vinduet) fortsatt gjør det. */
  function toApp(v, by) { return Math.round(v / (by || z) * 1024) / 1024; }
  function rectBy(r, by) {
    var x = toApp(r.left, by), y = toApp(r.top, by);
    return new DOMRect(x, y, toApp(r.right, by) - x, toApp(r.bottom, by) - y);
  }
  function rectToApp(r) { return rectZ === 1 ? r : rectBy(r, rectZ); }
  function pointToScreen(native, args) {
    return native.call(this, args[0] * z, args[1] * z);
  }
  // `scrollTo(x, y)` og `scrollTo({ left, top, behavior })`.
  function scrollToScreen(native, args) {
    if (args.length > 1) return native.call(this, args[0] * z, args[1] * z);
    var o = Object.assign({}, args[0]);
    if (o.left != null) o.left *= z;
    if (o.top != null) o.top *= z;
    return native.call(this, o);
  }
  // Lengdene i en mediespørring («(max-width: 560px)») er skjermens piksler.
  function scaleQuery(q, factor) {
    return q.replace(/((?:min|max)-(?:width|height)\s*:\s*)([\d.]+)px/g, function (m, head, n) {
      return head + (Math.round(n * factor * 1000) / 1000) + 'px';
    });
  }

  function install() {
    if (installed) return;
    installed = true;
    [Element.prototype, Range.prototype].forEach(function (proto) {
      patchMethod(proto, 'getBoundingClientRect', function (native) { return rectToApp(native.call(this)); });
      patchMethod(proto, 'getClientRects', function (native) {
        return Array.prototype.map.call(native.call(this), rectToApp);
      });
    });
    ['innerWidth', 'innerHeight', 'scrollX', 'scrollY', 'pageXOffset', 'pageYOffset'].forEach(function (n) {
      patchGetter(window, n, toApp);
    });
    ['scrollTo', 'scroll', 'scrollBy'].forEach(function (n) {
      patchMethod(window, n, scrollToScreen);
      patchMethod(Element.prototype, n, function (native, args) {
        return this === root ? scrollToScreen.call(this, native, args) : native.apply(this, args);
      });
    });
    /* Rot-elementet er siden selv: dets egne mål er skjermens. Alle andre
       elementer svarer allerede i appens piksler. */
    ['clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight', 'scrollTop', 'scrollLeft'].forEach(function (n) {
      patchGetter(Element.prototype, n, toApp, root);
    });
    ['clientX', 'clientY', 'pageX', 'pageY', 'x', 'y'].forEach(function (n) {
      patchGetter(MouseEvent.prototype, n, toApp);
      if (window.PointerEvent) patchGetter(PointerEvent.prototype, n, toApp);
      if (window.Touch) patchGetter(Touch.prototype, n, toApp);
    });
    ['elementFromPoint', 'elementsFromPoint'].forEach(function (n) {
      patchMethod(Document.prototype, n, pointToScreen);
    });
    if (window.VisualViewport) {
      ['width', 'height', 'offsetLeft', 'offsetTop', 'pageLeft', 'pageTop'].forEach(function (n) {
        patchGetter(VisualViewport.prototype, n, toApp);
      });
    }
    patchMethod(window, 'matchMedia', function (native, args) {
      return native.call(window, scaleQuery(String(args[0]), z));
    });
    // `rootMargin` måles mot skjermen; dnd-kit regner den ut av rektangler.
    // Nettleseren kutter desimalene, så det rundes i den retningen som gir plass.
    var NativeIO = window.IntersectionObserver;
    if (NativeIO) {
      window.IntersectionObserver = function (cb, opts) {
        if (z !== 1 && opts && opts.rootMargin && (!opts.root || opts.root === document)) {
          opts = Object.assign({}, opts, {
            rootMargin: opts.rootMargin.replace(/(-?[\d.]+)px/g, function (m, n) { return Math.ceil(n * z) + 'px'; }),
          });
        }
        return new NativeIO(cb, opts);
      };
      window.IntersectionObserver.prototype = NativeIO.prototype;
      // dnd-kit sammenligner svaret med `getBoundingClientRect`; er de uenige,
      // bygger den observatøren på nytt om og om igjen gjennom hele draget.
      ['boundingClientRect', 'intersectionRect'].forEach(function (n) {
        patchGetter(IntersectionObserverEntry.prototype, n, rectToApp);
      });
      patchGetter(IntersectionObserverEntry.prototype, 'rootBounds', function (r) {
        return r && rectBy(r, z);
      });
    }
  }

  function measure() {
    var probe = document.createElement('div');
    probe.style.position = 'absolute';
    probe.style.width = '1000px';
    root.appendChild(probe);
    var w = nativeRect.call(probe).width;
    root.removeChild(probe);
    return Math.abs(w - 1000) < 1 ? 1 : z;
  }

  /* Mediespørringene i stilarket kjenner ikke zoomen: på en 390 px bred
     telefon i 80 % har appen 487 px å rutte med, og det er dét grensene skal
     måles mot. De regnes derfor om ETT sted, for hele arket, fra sin
     opprinnelige tekst. */
  var mediaRules = null;
  function collectMediaRules() {
    var found = [];
    (function walk(rules) {
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (r.media && r.cssRules) {
          var text = r.media.mediaText;
          if (scaleQuery(text, 2) !== text) found.push({ rule: r, text: text });
        }
        if (r.cssRules) walk(r.cssRules);
      }
    })([].concat.apply([], [].map.call(document.styleSheets, function (s) {
      try { return [].slice.call(s.cssRules); } catch (e) { return []; }
    })));
    return found;
  }
  function applyMedia() {
    if (!mediaRules) {
      if (z === 1) return;
      mediaRules = collectMediaRules();
    }
    mediaRules.forEach(function (m) { m.rule.media.mediaText = scaleQuery(m.text, z); });
  }

  function applyScale() {
    z = scale / 100;
    if (z !== 1) install();
    root.style.zoom = z === 1 ? '' : String(z);
    if (z === 1) root.style.removeProperty('--ui-scale');
    else root.style.setProperty('--ui-scale', String(z));
    rectZ = z === 1 ? 1 : measure();
    applyMedia();
  }
  /* Demonstrasjonen peker på knappene i toppmenyen og setter skjulingen på
     pause mens den står på; valget selv røres ikke. */
  var suspended = false;
  function applyAutoHide() {
    root.classList.toggle('autohide-menu', autoHide && !suspended);
  }

  var listeners = [];
  function notify(what) {
    listeners.forEach(function (fn) {
      try { fn(what); } catch (e) { /* en lytter skal ikke velte de andre */ }
    });
  }

  /* Bytter størrelsen med en gang. Vinduet har fått en ny størrelse sett fra
     appen, og `resize` er signalet alt som måler allerede lytter på — det er
     også det nettleserens egen sidezoom sender. */
  function setScale(v) {
    var next = canScale ? normalizeScale(v) : DEFAULT_SCALE;
    if (next === scale) return true;
    var y = window.scrollY;
    scale = next;
    var saved = write(SCALE_KEY, String(scale));
    applyScale();
    window.dispatchEvent(new Event('resize'));
    window.scrollTo(0, y);
    notify('scale');
    return saved;
  }
  function setAutoHide(on) {
    autoHide = !!on;
    var saved = write(AUTOHIDE_KEY, autoHide ? '1' : '0');
    applyAutoHide();
    notify('autohide');
    return saved;
  }
  function setQuick(name, on) {
    quick[name] = !!on;
    var saved = write(QUICK_KEYS[name], quick[name] ? '1' : '0');
    notify('quick');
    return saved;
  }

  applyScale();
  applyAutoHide();

  window.HUSKIS_DISPLAY = {
    SCALES: SCALES,
    DEFAULT_SCALE: DEFAULT_SCALE,
    SCALE_KEY: SCALE_KEY,
    AUTOHIDE_KEY: AUTOHIDE_KEY,
    QUICK_KEYS: QUICK_KEYS,
    canScale: canScale,
    scale: function () { return scale; },
    setScale: setScale,
    // Trinnet over/under dagens, eller null ved grensen.
    step: function (dir) {
      var next = SCALES[SCALES.indexOf(scale) + dir];
      return next === undefined ? null : next;
    },
    autoHide: function () { return autoHide; },
    setAutoHide: setAutoHide,
    quick: function (name) { return quick[name]; },
    setQuick: setQuick,
    suspendAutoHide: function (on) {
      suspended = !!on;
      applyAutoHide();
      notify('autohide');
    },
    // Er toppmenyen skjult-ved-behov akkurat nå?
    autoHideActive: function () { return autoHide && !suspended; },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
  };
})();
