/*
  Regresjonstest: «UTFØRT»-SKUFFEN (docs/design-system.md, `.done-toggle`).

  Dekker, på desktop og mobil:
    1. Avkryssede punkter havner i en skuff som er LUKKET som standard: linja
       viser antallet, radene synes ikke og er ute av tabrekkefølgen.
    2. Linja åpner og lukker skuffen, for bare den ene lista.
    3. En åpen skuff overlever at brettet bygges på nytt, men ikke omlasting.
    4. Kryss på/av mens skuffen er åpen: raden blir synlig, antallet følger med.
    5. ⟲ og 🗑 virker med lukket skuff, og ingen rad blir stående forskjøvet.
    6. Navigering til et utført punkt (søket) åpner skuffen.
    7. Tastatur: fokus går til naboen når raden forsvinner inn i skuffen, og
       linja betjenes med Enter. Ligger naboen i en lukket kategori, går fokus
       til overskriften, ikke til en rad ingen ser.
    8. Linja er en trykkflate på minst 44 px som ikke dekker ⟲.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/done-drawer.test.js
*/
const F = require('./display-fixture.js');
const { log } = F;
const CARD = '#board .card[data-id="L1"]';
const ANIM = 700;                       // fly-kopien (600 ms) + margin (animasjonsfysikk)

const state = (p, id = 'L1') => p.evaluate((cid) => {
  const c = document.querySelector('#board .card[data-id="' + cid + '"]');
  const t = c.querySelector('.done-toggle');
  const rows = [...c.querySelectorAll('.items-done > .item')];
  return {
    linje: t.getClientRects().length > 0,
    åpen: t.getAttribute('aria-expanded') === 'true',
    antall: c.querySelector('.done-count').textContent,
    navn: t.getAttribute('aria-label'),
    rader: rows.map((r) => r.dataset.id),
    synlige: rows.filter((r) => r.getClientRects().length > 0).length,
    forskjøvet: [...c.querySelectorAll('.item')].filter((r) => r.style.transform).length,
  };
}, id);
const check = (p, id) => p.locator('#board .item[data-id="' + id + '"] .item-check').click();
const toggle = (p, sel = CARD) => p.locator(sel + ' .done-toggle').click();

async function run(b, navn, opts) {
  console.log('\n== ' + navn + ' ==');
  const p = await F.open(b, opts);
  const L = (n) => navn + ' ' + n;
  log(L('1: ingen linje når ingenting er utført'), !(await state(p)).linje);

  await check(p, 'I1-1'); await check(p, 'I1-3'); await check(p, 'I2-0');
  await p.waitForTimeout(ANIM);
  let s = await state(p);
  log(L('1: skuffen er lukket som standard og viser antallet'),
    s.linje && !s.åpen && s.antall === '(2)' && s.rader.length === 2 && s.synlige === 0, s);
  log(L('1: skjermlesernavnet sier liste og antall'), /Husarbeid/.test(s.navn) && /2$/.test(s.navn), s.navn);

  await toggle(p);
  s = await state(p);
  const nabo = await state(p, 'L2');
  log(L('2: linja åpner skuffen'), s.åpen && s.synlige === 2, s);
  log(L('2: naboens skuff er fortsatt lukket'), nabo.linje && !nabo.åpen && nabo.synlige === 0, nabo);

  const flate = await p.evaluate((sel) => {
    const r = document.querySelector(sel + ' .done-toggle').getBoundingClientRect();
    const g = document.querySelector(sel + ' .done-restore').getBoundingClientRect();
    return { h: r.height, luft: (g.left + g.width / 2 - 22) - r.right };
  }, CARD);
  log(L('8: trykkflaten er minst 44 px høy og går klar av ⟲-flaten'), flate.h >= 44 && flate.luft >= 0, flate);

  await p.evaluate(() => window.__huskis.render());
  log(L('3: åpen skuff overlever at brettet bygges på nytt'), (await state(p)).synlige === 2);

  await check(p, 'I1-0');
  s = await state(p);
  log(L('4: avkrysset med åpen skuff er synlig på plassen sin'),
    s.synlige === 3 && s.antall === '(3)' && s.rader[0] === 'I1-0', s);
  await check(p, 'I1-0');
  log(L('4: reaktivert går ut igjen og antallet følger med'), (await state(p)).antall === '(2)');
  await toggle(p);
  s = await state(p);
  log(L('2: linja lukker skuffen'), !s.åpen && s.synlige === 0, s);

  await p.locator(CARD + ' .done-restore').click();
  await p.waitForTimeout(ANIM);
  s = await state(p);
  log(L('5: ⟲ virker med lukket skuff, uten forskjøvne rader'),
    !s.linje && s.rader.length === 0 && s.forskjøvet === 0, s);
  await check(p, 'I1-1');
  await p.waitForTimeout(ANIM);
  await p.locator(CARD + ' .done-delete').click();
  await p.waitForTimeout(ANIM);
  s = await state(p);
  const kasse = await p.locator(CARD + ' .item-trash-btn .trashcan-count').textContent();
  log(L('5: 🗑 virker med lukket skuff'), !s.linje && kasse === '1', { s, kasse });

  await p.evaluate(() => window.__huskis.navigateToObject({ type: 'item', id: 'I2-0' }));
  await p.waitForFunction(() => document.activeElement && document.activeElement.dataset.id === 'I2-0',
    null, { timeout: 3000, polling: 50 }).catch(() => {});
  const mål = await state(p, 'L2');
  log(L('6: navigering til et utført punkt åpner skuffen'), mål.åpen && mål.synlige === 1
    && await p.evaluate(() => document.activeElement.dataset.id === 'I2-0'), mål);

  await p.locator('#board .item[data-id="I1-4"] .item-check').focus();
  await p.keyboard.press('Space');
  const fokus = await p.evaluate(() => document.activeElement.dataset.id || document.activeElement.className);
  log(L('7: fokus går til naboen, ikke til <body>'), fokus === 'I1-5', fokus);
  await p.locator(CARD + ' .done-toggle').focus();
  await p.keyboard.press('Enter');
  log(L('7: Enter åpner skuffen'), (await state(p)).åpen);

  await p.evaluate(() => {
    const c = __huskis.state.universes[0].groups[0].cards.find((x) => x.id === 'L3');
    c.items.splice(3);
    Object.assign(c.items[1], { isCat: true, collapsed: true });
    c.items[2].cat = c.items[1].id;
    __huskis.render();
  });
  await p.locator('#board .item[data-id="I3-0"] .item-check').focus();
  await p.keyboard.press('Space');
  const kat = await p.evaluate(() => {
    const a = document.activeElement;
    return { cls: a.className, id: (a.closest('[data-id]') || { dataset: {} }).dataset.id };
  });
  log(L('7: nabo i lukket kategori: fokus går til kategorioverskriften'),
    /cat-head/.test(kat.cls) && kat.id === 'I3-1', kat);

  // Avkryssingen skal stå i kontoens post på enheten før omlastingen (posten
  // skrives forsinket), ellers er det ikke skuffen som måles.
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.endsWith(':' + __huskis.authUser.id)
    && /"id":"I1-4"[^{}]*"done":true/.test(localStorage.getItem(k))), null, { timeout: 10000, polling: 100 });
  await p.reload();
  await p.waitForFunction(() => window.__huskis && __huskis.authUser && __huskis.lastMy
    && document.querySelector('#board .card[data-id="L1"]'), null, { timeout: 15000, polling: 200 });
  s = await state(p);
  log(L('3: etter omlasting er skuffen lukket igjen'), s.rader.includes('I1-4') && s.linje && !s.åpen && s.synlige === 0, s);

  log(L('ingen JS-feil'), p.errs.length === 0, p.errs);
  await p.context().close();
}

(async () => {
  const b = await F.chromium.launch();
  await run(b, 'desktop', { viewport: { width: 1200, height: 900 } });
  await run(b, 'mobil', { viewport: { width: 390, height: 780 }, mobile: true });
  await b.close();
  F.finish();
})();
