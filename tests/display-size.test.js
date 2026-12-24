/*
  Regresjonstest: VISNINGSSTØRRELSEN (Innstillinger → Utseende, docs/visning.md).

  Dekker:
    1. 100 % er appen urørt: ingen zoom, og nettleserens egne funksjoner står
       uendret (koordinatlaget legges ikke på).
    2. Alle sju trinnene på 390 px: vinduet appen ser er 390/skala, det appen
       måler stemmer med det som faktisk står på skjermen, og ingenting renner
       ut i bredden. Ytterpunktene også på 320 px, med alle knapper i
       toppmenyen fri for hverandre.
    3. Kontrollen: − og + i trinn på 10, avskrudd ved grensene, prosenten
       tilbakestiller, virker med modalen åpen, og huskes ved omlasting og
       utlogging.
    4. Ugyldige lagrede verdier gir 100 %.
    5. Størrelsen står på FØRSTE bilde, ikke først når app.js har kjørt.
    6. Kolonner og mediegrenser følger det skalerte vinduet (fasit regnet her).
    7. Objektmenyen forankres i knappen sin og blir på skjermen.
    8. Dra-og-slipp med mus og finger: objektet følger pekeren, og slippet
       lander der pekeren er.
    9. Berøringsfeltet på radens knapper holder seg nær 44 px på skjermen i
       80 %, uten at to felt overlapper.
   10. Popoverne og modalene får plass på en lav skjerm i 130 %.
   11. Det trangeste som finnes (320 px i 130 % = 246 app-piksler): objektmenyen,
       tidsfeltene og søkets valg får plass.
   11. Flere hele listepunkter i 80 % enn i 100 %.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/display-size.test.js
*/
const F = require('./display-fixture.js');
const G = require('./dnd-gestures.js');
const { log } = F;
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const MOBILE = { width: 390, height: 780 };
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const scaleOf = (p) => p.evaluate(() => window.HUSKIS_DISPLAY.scale());
const setScale = async (p, n) => { await p.evaluate((v) => window.HUSKIS_DISPLAY.setScale(v), n); await p.waitForTimeout(150); };

async function phone(b) {
  const p = await F.open(b, { viewport: MOBILE, mobile: true });
  const urort = await p.evaluate(() => [
    document.documentElement.style.zoom, String(Element.prototype.getBoundingClientRect).includes('[native code]'),
    Object.getOwnPropertyDescriptor(window, 'innerWidth').get.toString().includes('[native code]')]);
  log('1: 100 % har ingen zoom og nettleserens egne funksjoner', urort[0] === '' && urort[1] && urort[2], urort);

  const telt = {};
  for (const s of [70, 80, 90, 100, 110, 120, 130]) {
    await setScale(p, s);
    const z = s / 100;
    const sett = await p.evaluate(() => {
      const r = document.querySelector('#board .card .item-cog').getBoundingClientRect();
      return { iw: innerWidth, x: r.x, y: r.y, w: r.width };
    });
    const ekte = await F.box(p, '#board .card .item-cog');
    log(`2: ${s} %: appens vindu er 390/${z}`, near(sett.iw, 390 / z, 0.5), sett.iw);
    log(`2: ${s} %: målt × skala = det som står på skjermen`,
      near(sett.x * z, ekte.x) && near(sett.y * z, ekte.y) && near(sett.w * z, ekte.width), [sett, ekte]);
    log(`2: ${s} %: ingen vannrett rulling`, await overflow(p) <= 0, await overflow(p));
    telt[s] = await F.wholeItems(p, MOBILE.height);
  }
  log('11: 80 % viser flere hele listepunkter enn 100 %', telt[80] > telt[100], telt);

  /* 9 */
  await setScale(p, 80);
  const felt = await p.evaluate(() => {
    const rader = [...document.querySelectorAll('#board .card[data-id="L0"] .item')].slice(0, 3)
      .map((r) => r.getBoundingClientRect().top);
    return { h: parseFloat(getComputedStyle(document.querySelector('.item-cog'), '::after').height), pitch: rader[1] - rader[0] };
  });
  log('9: berøringsfeltet er minst 43 px på skjermen i 80 %', felt.h * 0.8 >= 43, felt.h * 0.8);
  log('9: … og ikke høyere enn avstanden mellom radene', felt.h <= felt.pitch, felt);

  /* 8, finger — også med siden rullet, der de to koordinatsystemene skilles */
  for (const s of [80, 130]) {
    await setScale(p, s);
    await p.evaluate(() => { __huskis.render(); window.scrollTo(0, 60); });
    await p.waitForTimeout(200);
    const fra = await F.at(p, '#board .item[data-id="I0-1"] .item-text');
    await G.lift(p, fra, true);
    const til = await F.at(p, '#board .item[data-id="I0-3"]:not([data-dnd-placeholder])');
    await G.travel(p, async () => ({ x: til.x, y: til.y + 12 }), true);
    const loftet = await F.box(p, '[data-dnd-dragging]');
    log(`8: ${s} %, finger: den løftede raden ligger under fingeren`,
      loftet.y - 4 <= til.y + 12 && loftet.y + loftet.height + 4 >= til.y + 12, [loftet, til]);
    await G.drop(p, undefined, true);
    await p.waitForFunction(() => !document.querySelector('[data-dnd-dragging]'));
    await p.waitForTimeout(300);
    const orden = await p.evaluate(() => [...document.querySelectorAll('#board .card[data-id="L0"] .item')].map((e) => e.dataset.id));
    log(`8: ${s} %, finger: raden landet etter rad 3`, orden.indexOf('I0-1') > orden.indexOf('I0-2'), orden.slice(0, 5));
    await F.seed(p);
  }

  /* 3 */
  await setScale(p, 100);
  await p.evaluate(() => window.scrollTo(0, 0));
  await F.openAppearance(p);
  const verdi = () => p.locator('#scale-value').textContent();
  log('3: kontrollen viser 100 %', await verdi() === '100 %', await verdi());
  for (let i = 0; i < 3; i++) await p.locator('#scale-down').click();
  log('3: tre trykk på − gir 70 % og − er avskrudd', await verdi() === '70 %' && await p.locator('#scale-down').isDisabled(), await verdi());
  log('3: fokus står igjen i kontrollen ved grensen', await p.evaluate(() => document.activeElement.id) === 'scale-value');
  log('3: modalen står fortsatt åpen', await p.locator('#account-modal').isVisible());
  for (let i = 0; i < 6; i++) await p.locator('#scale-up').click();
  log('3: seks trykk på + gir 130 % og + er avskrudd', await verdi() === '130 %' && await p.locator('#scale-up').isDisabled(), await verdi());
  log('3: hele kontrollen er på skjermen i 130 %', await p.evaluate(() => {
    const r = document.getElementById('scale-up').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight; }));
  await p.locator('#scale-value').click();
  log('3: trykk på prosenten gir 100 %', await verdi() === '100 %' && await scaleOf(p) === 100);
  log('3: prosenten sier hva trykket gjør', /tilbake til 100 %/.test(await p.locator('#scale-value').getAttribute('aria-label')));
  await p.locator('#scale-down').click(); await p.locator('#scale-down').click();
  await p.reload();
  await p.waitForFunction(() => window.__huskis && __huskis.authUser && __huskis.lastMy, null, { polling: 100 });
  log('3: 80 % huskes etter omlasting', await scaleOf(p) === 80);
  await p.evaluate(() => __huskis.logout());
  await p.waitForFunction(() => document.body.classList.contains('no-auth'), null, { polling: 100 });
  log('3: … og etter utlogging', await p.evaluate(() => localStorage.getItem('huskis-scale')) === '80' && await scaleOf(p) === 80);
  log('ingen JS-feil (telefon)', p.errs.length === 0, p.errs);
  await p.context().close();
}

async function narrow(b) {
  for (const s of [70, 130]) {
    const p = await F.open(b, { viewport: { width: 320, height: 640 }, mobile: true, settings: { 'huskis-scale': String(s) } });
    const kryss = await p.evaluate(() => {
      const r = [...document.querySelectorAll('.corner-btn, #nav-crumb, #add-card-btn, .main-tab')]
        .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible')
        .map((e) => [e.id, e.getBoundingClientRect()]);
      const ut = [];
      r.forEach(([a, x], i) => {
        if (x.left < -0.5 || x.right > innerWidth + 0.5 || x.width < 20) ut.push(a);
        r.slice(i + 1).forEach(([c, y]) => {
          if (x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1) ut.push(a + '/' + c);
        });
      });
      return ut;
    });
    log(`2: 320 px i ${s} %: ingen knapp i toppmenyen overlapper eller faller ut`, kryss.length === 0, kryss);
    log(`2: 320 px i ${s} %: ingen vannrett rulling`, await overflow(p) <= 0);
    for (const id of ['search-btn', 'events-btn', 'notif-btn', 'ideas-btn', 'account-btn', 'nav-crumb']) {
      await p.locator('#' + id).click();
      await p.waitForTimeout(120);
      const ut = await p.evaluate(() => {
        const m = document.querySelector('.modal-overlay:not([hidden]) .modal');
        if (!m) return 'ingen modal';
        const r = m.getBoundingClientRect(), k = m.querySelector('.modal-head .icon-btn:last-child').getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth + 0.5 && r.top >= 0 && r.bottom <= innerHeight + 0.5 && k.right <= r.right ? '' : JSON.stringify(r);
      });
      log(`10: 320 px i ${s} %: modalen bak ${id} får plass`, ut === '', ut);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(60);
    }
    log(`ingen JS-feil (320 px, ${s} %)`, p.errs.length === 0, p.errs);
    await p.context().close();
  }
}

async function desktop(b) {
  /* 6: kolonnefasit, regnet for hånd fra docs/board-layout.md: gap 40, sidene
     40 + 40, minst 380 per kolonne → floor((1200/z − 80 + 40) / 420). */
  const fasit = { 70: 3, 80: 3, 100: 2, 130: 2 };
  const p = await F.open(b, { viewport: { width: 1200, height: 800 } });
  for (const s of [70, 80, 100, 130]) {
    await setScale(p, s);
    await p.waitForTimeout(100);
    const n = await p.locator('#board > .board-col').count();
    log(`6: 1200 px i ${s} % gir ${fasit[s]} kolonner`, n === fasit[s], n);
  }
  await p.setViewportSize({ width: 700, height: 390 });
  const stablet = () => p.evaluate(() => getComputedStyle(document.getElementById('topbar-row-lists')).flexDirection);
  await setScale(p, 100);
  const for100 = await stablet();
  await setScale(p, 130);                              // 700/1,3 = 538 < 620
  log('6: toppmenyens mediegrense følger det skalerte vinduet', for100 === 'row' && await stablet() === 'column', [for100, await stablet()]);
  await setScale(p, 100);
  log('6: … og er tilbake på 100 %', await stablet() === 'row');

  /* 7, 8 (mus), 10 */
  for (const s of [80, 130]) {
    await p.setViewportSize({ width: 1200, height: 800 });
    await setScale(p, s);
    await F.seed(p);
    // dnd-kit følger målene med IntersectionObserver og sammenligner med
    // `getBoundingClientRect`: er de i hver sin målestokk, måler den uavbrutt.
    const io = await p.evaluate(() => new Promise((ferdig) => {
      const el = document.querySelector('#board .item[data-id="I0-2"]');
      // Ingen avrunding: dnd-kit sammenligner med `===`, også `right - left`.
      const tall = (r) => [r.x, r.y, r.right - r.left, r.bottom - r.top];
      el.scrollIntoView({ block: 'center' });
      new IntersectionObserver((e, o) => {
        o.disconnect();
        ferdig([tall(el.getBoundingClientRect()), tall(e[0].boundingClientRect), tall(e[0].intersectionRect),
          [innerWidth, innerHeight].map(Math.round), tall(e[0].rootBounds).slice(2).map(Math.round)].map(String));
      }).observe(el);
    }));
    log(`8: ${s} %: IntersectionObserver svarer i samme koordinater som DOM-en`,
      io[0] === io[1] && io[0] === io[2] && io[3] === io[4], io);
    // Autorullingen i dnd-kit spør siden hva som ligger under pekeren.
    const [treff, rull] = await p.evaluate(() => {
      const el = document.querySelector('#board .item[data-id="I0-2"]');
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.bottom - 3;
      const inni = (e) => !!e && el.contains(e);
      const ut = [inni(document.elementFromPoint(x, y)) && inni(document.elementsFromPoint(x, y)[0])];
      document.documentElement.scrollTo(0, 60);
      ut.push(Math.round(window.scrollY));
      window.scrollTo(0, 0);
      return ut;
    });
    log(`8: ${s} %: elementFromPoint treffer det som står der`, treff);
    log(`8: ${s} %: rulling på <html> er i samme mål som på vinduet`, rull === 60, rull);
    const knapp = await F.box(p, '#board .card[data-id="L0"] .item[data-id="I0-2"] .item-cog');
    await p.locator('#board .item[data-id="I0-2"] .item-cog').click();
    await p.waitForTimeout(150);
    const meny = await F.box(p, '#obj-menu-panel');
    log(`7: ${s} %: objektmenyen står inntil knappen og på skjermen`,
      (Math.abs(meny.x - knapp.x - knapp.width) < 24 || Math.abs(meny.x + meny.width - knapp.x) < 24) &&
      meny.y >= 0 && meny.y + meny.height <= 800 && meny.x >= 0 && meny.x + meny.width <= 1200, [knapp, meny]);
    await p.keyboard.press('Escape');
    const fra = await F.at(p, '#board .card[data-id="L0"] .card-title');
    await G.lift(p, fra, false);
    const mal = await F.at(p, '#board .card[data-id="L1"]:not([data-dnd-placeholder]) .card-head');
    await G.travel(p, async () => ({ x: mal.x, y: mal.y + 14 }), false);
    const loftet = await F.box(p, '[data-dnd-dragging]');
    const under = loftet.x - 4 <= mal.x && loftet.x + loftet.width + 4 >= mal.x &&
      loftet.y - 4 <= mal.y + 14 && loftet.y + loftet.height + 4 >= mal.y + 14;
    log(`8: ${s} %, mus: den løftede lista ligger under pekeren`, under, [loftet, mal]);
    await G.drop(p, undefined, false);
    await p.waitForFunction(() => !document.querySelector('[data-dnd-dragging]'));
    await p.waitForTimeout(300);
    const orden = await p.evaluate(() => __huskis.state.universes[0].groups[0].cards.slice()
      .sort((x, y) => x.pos - y.pos).map((c) => c.id));
    log(`8: ${s} %, mus: lista byttet plass med naboen`, orden.indexOf('L0') > orden.indexOf('L1'), orden);
    await p.setViewportSize({ width: 844, height: 390 });
    await p.waitForTimeout(150);
    await F.openAppearance(p);
    const m = await F.box(p, '#account-modal .modal');
    log(`10: ${s} %: konto-modalen får plass i 390 px høyde`, m.y >= 0 && m.y + m.height <= 390.5, m);
    await p.keyboard.press('Escape');                  // Utseende → hovedmenyen
    await p.keyboard.press('Escape');
  }
  log('ingen JS-feil (desktop)', p.errs.length === 0, p.errs);
  await p.context().close();

  /* 4 + 5: kaldstart, uten innlogging. */
  for (const [lagret, vent] of [['75', 100], ['abc', 100], ['1000', 100], ['', 100], ['0.8', 100], ['80', 80]]) {
    const ctx = await b.newContext({ viewport: MOBILE });
    await ctx.addInitScript((v) => {
      localStorage.setItem('huskis-scale', v);
      requestAnimationFrame(() => { window.__forste = [document.documentElement.style.zoom, !!window.__huskis]; });
    }, lagret);
    const q = await ctx.newPage();
    const app = [];
    await q.route('**/app.js*', async (r) => { app.push(1); await new Promise((k) => setTimeout(k, 400)); r.continue(); });
    await q.goto(F.BASE + '/?mock=1');
    const got = await q.evaluate(() => [HUSKIS_DISPLAY.scale(), window.__forste]);
    log(`4: lagret «${lagret}» gir ${vent} %`, got[0] === vent, got);
    if (vent === 80) log('5: 80 % står på første bilde, før app.js', got[1][0] === '0.8' && got[1][1] === false, got[1]);
    await ctx.close();
  }
}

/* 11 */
async function trangest(b) {
  // Uten støtte for `zoom` skal INGENTING regnes om, og valget er borte.
  const u = await F.open(b, { viewport: { width: 390, height: 780 }, mobile: true, settings: { 'huskis-scale': '80' },
    init: () => { const n = CSS.supports; CSS.supports = (...a) => a[0] !== 'zoom' && n.apply(CSS, a); } });
  await F.openAppearance(u);
  log('11: uten støtte for skalering er appen 100 %, uendret og uten valget', await u.evaluate(() =>
    HUSKIS_DISPLAY.scale() === 100 && innerWidth === 390 && !document.documentElement.style.zoom &&
    /native code/.test(document.elementFromPoint)) && !(await u.locator('#scale-setting').isVisible()) &&
    await u.locator('#autohide-toggle').isVisible());
  await u.context().close();

  const p = await F.open(b, { viewport: { width: 320, height: 640 }, mobile: true, settings: { 'huskis-scale': '130' } });
  await p.locator('#board .item[data-id="I0-3"] .item-cog').click();
  const meny = await F.box(p, '#obj-menu-panel');
  log('11: 320 px i 130 %: objektmenyen har luft på begge sider', meny.x >= 8 && meny.x + meny.width <= 312, meny);
  await p.locator('#obj-menu-panel').getByText('Tidsplan', { exact: true }).click();
  await p.waitForTimeout(350);
  const felt = await Promise.all(['.time-date', '.time-clock'].map((s) => F.box(p, '#obj-menu-panel ' + s)));
  log('11: … og hele dato- og klokkefeltet ligger inni den',
    felt.every((f) => f.x >= meny.x && f.x + f.width <= meny.x + meny.width), felt);
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  await p.locator('#search-btn').click();
  await p.waitForTimeout(250);
  const seg = await p.evaluate(() => [...document.querySelectorAll('#search-scope .seg-btn')]
    .map((e) => [e.textContent, e.scrollWidth, e.clientWidth]));
  log('11: … og søkets valg renner ikke inn i hverandre', seg.length === 4 && seg.every((x) => x[1] <= x[2]), seg);
  log('ingen JS-feil (320 px)', p.errs.length === 0, p.errs);
  await p.context().close();
}

(async () => {
  const b = await F.chromium.launch();
  await Promise.all([phone(b), narrow(b), desktop(b), trangest(b)]);
  await b.close();
  F.finish();
})().catch((e) => { console.error(e); process.exit(1); });
