/*
  Regresjonstest: AUTOMATISK SKJULT TOPPMENY (Innstillinger → Utseende,
  docs/menus.md «Automatisk skjult toppmeny»).

  Dekker:
    1. Av (standard): ingen ≡, og toppmenyen står der den alltid har stått.
    2. På: hele menyen er borte, ≡ står i hjørnet (minst 44 px på skjermen),
       og det første kortet begynner rett under den — likt som alle andre kort.
    3. Åpning og lukking flytter verken innhold eller rulling. ≡ og ✕ er samme
       knapp på samme sted, med `aria-expanded`.
    4. Lukkes av: ✕, trykk utenfor (som ikke gjør noe med det under), rulling,
       fanebytte, et menyvalg, Escape og Androids tilbakeknapp — og IKKE av at
       man ruller oppover med menyen lukket (den åpner seg ikke).
    5. Escape tar det øverste laget først; fokus havner på ≡ når modalen en
       skjult knapp åpnet, lukkes.
    6. En pågående redigering overlever at menyen åpnes og lukkes.
    7. Prikken på ≡ følger varsler og invitasjoner, og er borte i åpen meny.
    8. Dra-og-slipp: en liste holdt øverst åpner menyen, navigasjonsknappen er
       et slippmål der den vises, og menyen lukkes etterpå. Et raskt slipp
       øverst treffer ikke det usynlige målet. Et listepunkt åpner den ikke.
       Med finger og mus, i 100 og 80 %.
    9. Innstillingen virker med konto-modalen åpen, rører ikke størrelsen og
       huskes ved omlasting.
   10. ≡ er borte før innlogging, i notat-editoren og under demonstrasjonen,
       der menyen i stedet står fast.
   11. Den sikre sonen: ≡ og det første kortet går klar av den i 80 %.
   12. Snarveiene ved ≡: søk og favoritter har hver sin bryter, som bare kan
       brukes når menyen skjules. De står til venstre for ≡, åpner sitt vindu
       og får fokus tilbake, viker for den åpne menyen, notat-editoren,
       oppskriftsvisningen, demonstrasjonen og innloggingen, og huskes ved
       omlasting. Under avskrudde brytere står det hva de krever.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/autohide-menu.test.js
*/
const F = require('./display-fixture.js');
const G = require('./dnd-gestures.js');
const { log } = F;
const MOBILE = { width: 390, height: 780 };
const ON = { 'huskis-autohide-menu': '1' };
const ANIM = 260;                       // 180 ms overgang + margin (animasjonsfysikk)

// Overgangen ferdig: varigheten, og så til nettleseren selv sier at ingenting
// beveger seg — på en travel maskin kan den siste rammen komme senere.
const ro = async (p) => {
  await p.waitForTimeout(ANIM);
  await p.waitForFunction(() => ['topbar', 'corner-controls'].every((id) =>
    !document.getElementById(id).getAnimations().length), null, { polling: 30 });
};
const shown = (p) => p.evaluate(() => {
  const cs = getComputedStyle(document.getElementById('topbar'));
  return cs.visibility === 'visible' && cs.display !== 'none';
});
const isOpen = (p) => p.evaluate(() => document.getElementById('menu-toggle').getAttribute('aria-expanded') === 'true');
const toggle = (p) => p.locator('#menu-toggle');
const openMenu = async (p) => { await toggle(p).click(); await ro(p); };
const scrollY = (p) => p.evaluate(() => window.scrollY);
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function basics(b) {
  const p = await F.open(b, { viewport: MOBILE, mobile: true });
  log('1: av er standard: ingen ≡, menyen står', !(await toggle(p).isVisible()) && await shown(p));
  const bar = await F.box(p, '#topbar');
  const kort0 = await F.box(p, '#board .card');
  log('1: første kort begynner under menyen', kort0.y > bar.y + bar.height, [bar, kort0]);
  const antall0 = await F.wholeItems(p, MOBILE.height);

  /* 9: slås på fra modalen */
  await F.openAppearance(p);
  await p.locator('#autohide-toggle').click();
  await ro(p);
  log('9: skjulingen virker med en gang, og modalen står åpen',
    !(await shown(p)) && await p.locator('#account-modal').isVisible());
  log('9: størrelsen er urørt', await p.evaluate(() => HUSKIS_DISPLAY.scale()) === 100);
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');                    // Utseende → hovedmenyen → lukket
  await p.waitForTimeout(100);
  log('5: fokus går til ≡ når knappen som åpnet modalen er skjult',
    await p.evaluate(() => document.activeElement.id) === 'menu-toggle', await p.evaluate(() => document.activeElement.id));

  /* 2 */
  const tog = await F.box(p, '#menu-toggle');
  const kort = await F.box(p, '#board .card');
  const luft = kort.y - tog.y - tog.height;
  log('2: første kort begynner rett under ≡', luft >= 11 && luft <= 20, luft);
  const kanter = await p.evaluate(() => [...document.querySelectorAll('#board .card')].map((c) =>
    Math.round(c.getBoundingClientRect().right - c.querySelector('.card-cog').getBoundingClientRect().right)));
  log('2: menyknappen står likt på det første kortet som på de andre', new Set(kanter).size === 1, kanter);
  for (const v of [70, 80, 130]) {
    await p.evaluate((n) => HUSKIS_DISPLAY.setScale(n), v);
    await p.waitForTimeout(100);
    const [t, k] = [await F.box(p, '#menu-toggle'), await F.box(p, '#board .card')];
    log(`2: … også i ${v} %`, k.y >= t.y + t.height + 8, [t, k]);
  }
  await p.evaluate(() => HUSKIS_DISPLAY.setScale(100));
  await p.waitForTimeout(100);
  log('2: flere hele listepunkter enn med menyen', await F.wholeItems(p, MOBILE.height) > antall0, [antall0, await F.wholeItems(p, MOBILE.height)]);
  log('2: ≡ er minst 44 px og innenfor skjermen', tog.width >= 44 && tog.height >= 44 && tog.x + tog.width <= 390, tog);
  log('2: ≡ dekker ikke kortets menyknapp', !overlap(tog, await F.box(p, '#board .card-cog')), await F.box(p, '#board .card-cog'));
  await p.locator('#board .card-cog').first().click();
  log('2: … den åpner objektmenyen', await p.locator('#obj-menu').isVisible());
  await p.keyboard.press('Escape');

  /* 3 */
  await p.evaluate(() => window.scrollTo(0, 300));
  await p.waitForTimeout(80);
  const y0 = await F.box(p, '#board .item[data-id="I0-9"]');
  await openMenu(p);
  log('3: menyen er åpen, ≡ sier det', await shown(p) && await isOpen(p));
  log('3: ✕ står der ≡ sto', JSON.stringify(await F.box(p, '#menu-toggle')) === JSON.stringify(tog));
  log('3: innhold og rulling står stille', JSON.stringify(await F.box(p, '#board .item[data-id="I0-9"]')) === JSON.stringify(y0) && await scrollY(p) === 300);
  const dekk = await p.evaluate(() => {
    const t = document.getElementById('menu-toggle').getBoundingClientRect();
    return [...document.querySelectorAll('.corner-btn:not(#menu-toggle), .main-tab, #nav-crumb, #add-card-btn')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.left < t.right && t.left < r.right && r.top < t.bottom && t.top < r.bottom; }).map((e) => e.id);
  });
  log('3: ✕ ligger ikke oppå noen av menyens knapper', dekk.length === 0, dekk);
  await openMenu(p);
  log('4: ✕ lukker', !(await shown(p)) && await scrollY(p) === 300);

  /* 4 */
  await openMenu(p);
  const punkt = await F.at(p, '#board .item[data-id="I0-10"] .item-check');
  await p.touchscreen.tap(punkt.x, punkt.y);
  await ro(p);
  const gjort = () => p.evaluate(() => !!__huskis.state.universes[0].groups[0].cards.find((c) => c.id === 'L0').items.find((i) => i.id === 'I0-10').done);
  log('4: trykk utenfor lukker uten å krysse av det under', !(await shown(p)) && !(await gjort()));
  const punkt2 = await F.at(p, '#board .item[data-id="I0-10"] .item-check');
  await p.touchscreen.tap(punkt2.x, punkt2.y);
  log('4: … neste trykk virker som vanlig', await gjort());
  await openMenu(p);
  await G.touchStart(p, 180, 600);
  for (let y = 580; y > 460; y -= 20) await G.touchMove(p, 180, y);
  await G.touchEnd(p);
  await ro(p);
  log('4: rulling lukker', !(await shown(p)));
  await p.evaluate(() => window.scrollTo(0, 0));
  await ro(p);               // fraværsbevis
  log('4: rulling oppover åpner den ikke', !(await shown(p)));
  await openMenu(p);
  await p.keyboard.press('Escape');
  log('4: Escape lukker, og fokus står på ≡', !(await isOpen(p)) && await p.evaluate(() => document.activeElement.id) === 'menu-toggle');
  for (const [id, sel] of [['search-btn', '#search-modal'], ['events-btn', '#events-modal'], ['nav-crumb', '#nav-modal']]) {
    await openMenu(p);
    await p.locator('#' + id).click();
    log(`4: ${id} åpner sitt og lukker menyen`, await p.locator(sel).isVisible() && !(await isOpen(p)));
    await p.keyboard.press('Escape');
    log(`5: Escape lukket bare ${sel}`, !(await p.locator(sel).isVisible()) && !(await isOpen(p)));
  }
  await openMenu(p);
  await p.evaluate(() => __huskis.openSearchModal());
  await p.keyboard.press('Escape');
  log('5: med et lag over tar Escape laget, ikke menyen', await isOpen(p) && !(await p.locator('#search-modal').isVisible()));
  log('4: tilbakeknappen lukker menyen, og neste trykk går til systemet', await p.evaluate(() => __huskis.systemBack()) === true &&
    !(await isOpen(p)) && await p.evaluate(() => __huskis.systemBack()) === false);
  for (const tab of ['notes', 'recipes', 'lists']) {
    await openMenu(p);
    await p.locator('#tab-' + tab).click();
    await ro(p);
    log(`4: bytte til ${tab} lukker`, !(await shown(p)) && await p.evaluate((t) => localStorage.getItem('huskis-tab') === t, tab));
  }
  await openMenu(p);
  await p.locator('#add-card-btn').click();
  await ro(p);
  const felt = await p.evaluate(() => { const a = document.activeElement; return { edit: a.classList.contains('edit-input'), y: a.getBoundingClientRect().top }; });
  log('4: «＋ Liste» lukker og gir navnefeltet fokus', !(await shown(p)) && felt.edit, felt);

  /* 6 */
  await p.locator('#board .edit-input').fill('Halvskrevet navn');
  // Ekte trykk: et `click()` fra skriptet flytter aldri fokus, og beviser ingenting.
  await toggle(p).tap();
  await ro(p);
  const redigerer = await p.evaluate(() => document.activeElement.classList.contains('edit-input'));
  log('6: et trykk på ≡ åpner menyen uten å avslutte redigeringen', redigerer && await isOpen(p));
  await toggle(p).tap();
  await ro(p);
  log('6: feltet og teksten står etter åpning og lukking',
    await p.evaluate(() => { const a = document.activeElement; return a.classList.contains('edit-input') && a.value; }) === 'Halvskrevet navn');
  await p.keyboard.press('Enter');
  log('6: navnet er lagret', await p.evaluate(() => __huskis.state.universes[0].groups[0].cards.some((c) => c.title === 'Halvskrevet navn')));

  /* 4: piltastene bytter fane uten noe klikk — og fra toppen heller ingen rulling. */
  await p.evaluate(() => window.scrollTo(0, 0));
  await ro(p);
  await openMenu(p);
  await p.locator('#tab-lists').focus();
  await p.keyboard.press('ArrowRight');
  await ro(p);
  log('4: fanebytte med piltast lukker', !(await isOpen(p)) && await p.evaluate(() => localStorage.getItem('huskis-tab')) === 'notes');
  await p.evaluate(() => document.getElementById('tab-lists').click());

  /* 5: et mål i den skjulte menyen kan ikke ta fokus — da får ≡ det. */
  await p.evaluate(() => __huskis.navigateToObject({ type: 'group', id: 'GRP0' }));
  await ro(p);
  log('5: navigering til en mappe setter fokus på ≡', await p.evaluate(() => document.activeElement.id) === 'menu-toggle');

  /* 3: fanenes navn står helt ut, også den aktive (som er fetere) — i begge
     utgavene av toppmenyen. 372 ligger like under grensen der bryteren får egen linje. */
  const kuttet = [];
  for (const skjul of [true, false]) {
    await p.evaluate((on) => HUSKIS_DISPLAY.setAutoHide(on), skjul);
    for (const skala of [80, 100, 110, 120, 130]) {
      await p.evaluate((v) => HUSKIS_DISPLAY.setScale(v), skala);
      for (const bredde of [320, 344, 360, 372, 375, 384, 390, 406, 412, 430]) {
        await p.setViewportSize({ width: bredde, height: 780 });
        kuttet.push(...await p.evaluate((navn) => [...document.querySelectorAll('.main-tab')].flatMap((t) => {
          const var_ = t.classList.contains('is-active');
          const e = t.querySelector('span');
          const ut = [false, true].filter((on) => { t.classList.toggle('is-active', on); return e.scrollWidth > e.clientWidth; });
          t.classList.toggle('is-active', var_);
          return ut.map((on) => [navn, e.textContent, on].join(' '));
        }), `${bredde}@${skala} skjul=${skjul}`));
      }
    }
  }
  log('3: ingen fane kuttes på telefonbredder, i noen størrelse', kuttet.length === 0, kuttet);
  await p.evaluate(() => HUSKIS_DISPLAY.setAutoHide(true));
  await p.setViewportSize(MOBILE);
  await p.evaluate(() => HUSKIS_DISPLAY.setScale(100));

  /* 7 */
  const prikk = () => p.locator('.menu-toggle-dot').isVisible();
  await ro(p);
  log('7: ingen prikk uten noe nytt', !(await prikk()));
  // Merkene males også av appens egen synk, så tilstanden settes og måles i
  // samme runde — ellers kan en bakgrunnsrunde slukke merket imellom.
  const merke = (id, on) => p.evaluate(([i, tent]) => {
    const el = document.getElementById(i), dot = document.querySelector('.menu-toggle-dot');
    el.hidden = !tent;
    return { prikk: getComputedStyle(dot).display !== 'none', merke: el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' };
  }, [id, on]);
  for (const id of ['notif-badge', 'account-badge']) {
    const lukket = await merke(id, true);
    log(`7: ${id} tenner prikken`, lukket.prikk && !lukket.merke, lukket);
    await openMenu(p);
    const aapen = await merke(id, true);
    log(`7: … som er borte i åpen meny, der ${id} selv vises`, !aapen.prikk && aapen.merke, aapen);
    await openMenu(p);
    log(`7: … og slukner med ${id}`, !(await merke(id, false)).prikk);
  }

  /* 10 */
  await p.evaluate(() => __huskis.tour.start());
  await ro(p);
  log('10: demonstrasjonen har menyen fast framme', await shown(p) && !(await toggle(p).isVisible()));
  await p.evaluate(() => __huskis.tour.skipAll());
  await ro(p);
  log('10: … og den skjules igjen etterpå', !(await shown(p)) && await toggle(p).isVisible());
  await p.reload();
  await p.waitForFunction(() => window.__huskis && __huskis.authUser && __huskis.lastMy, null, { polling: 100 });
  log('9: huskes etter omlasting, og starter lukket', !(await shown(p)) && await toggle(p).isVisible());
  await p.evaluate(() => __huskis.logout());
  await p.waitForFunction(() => document.body.classList.contains('no-auth'), null, { polling: 100 });
  log('10: ingen ≡ på innloggingsskjermen', !(await toggle(p).isVisible()));
  log('ingen JS-feil (telefon)', p.errs.length === 0, p.errs);
  await p.context().close();
}

async function drag(b, touch, scale) {
  const navn = `${touch ? 'finger' : 'mus'}, ${scale} %`;
  const p = await F.open(b, { viewport: touch ? MOBILE : { width: 1000, height: 760 }, mobile: touch,
    settings: Object.assign({ 'huskis-scale': String(scale) }, ON) });
  const gruppe = () => p.evaluate(() => __huskis.state.universes[0].groups.map((g) => g.cards.map((c) => c.id).join()).join(' | '));
  // Kort første liste, så neste liste (den som dras) står på skjermen i 100 %.
  const korte = async () => {
    await p.evaluate(() => {
      __huskis.state.universes[0].groups[0].cards[0].items.length = 4;
      __huskis.render();
      window.scrollTo(0, 0);
    });
    await p.waitForTimeout(150);
  };
  await korte();
  const for_ = await gruppe();
  const loft = async (sel) => { await G.lift(p, await F.at(p, sel), touch); };
  const slutt = async () => {
    await G.drop(p, undefined, touch);
    await p.waitForFunction(() => !document.querySelector('[data-dnd-dragging]'));
    await ro(p);
  };

  // Lista holdes øverst → menyen → slipp på navigasjonsknappen.
  await loft('#board .card[data-id="L1"] .card-title');
  log(`8: ${navn}: løftet alene åpner ikke menyen`, !(await shown(p)));
  // Pausen måles i siden selv: fra pekeren er øverst til menyen åpner seg.
  await p.evaluate(() => {
    const reach = document.getElementById('menu-toggle').getBoundingClientRect().bottom;
    window.addEventListener('pointermove', (e) => { if (e.clientY <= reach && !window.__topp) window.__topp = performance.now(); }, true);
    new MutationObserver(() => {
      if (document.documentElement.classList.contains('menu-open') && !window.__apen) window.__apen = performance.now();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  });
  await G.travel(p, async () => ({ x: 150, y: 20 }), touch);
  await p.waitForFunction(() => document.documentElement.classList.contains('menu-open'), null, { timeout: 3000, polling: 50 }).catch(() => {});
  log(`8: ${navn}: lista holdt øverst åpner menyen, og draget lever`,
    await shown(p) && await p.locator('[data-dnd-dragging]').count() === 1);
  const pause = await p.evaluate(() => window.__apen - window.__topp);
  log(`8: ${navn}: … først etter en pause, så den som farer forbi ikke åpner den`, pause >= 150, Math.round(pause));
  await G.travel(p, () => F.at(p, '#nav-crumb'), touch);
  await p.waitForTimeout(100);
  log(`8: ${navn}: navigasjonsknappen markeres`, await p.evaluate(() => document.getElementById('nav-crumb').classList.contains('drop-target')));
  await slutt();
  log(`8: ${navn}: slippet spør hvor lista skal, og menyen er lukket igjen`,
    await p.locator('#place-modal').isVisible() && !(await shown(p)));
  await p.keyboard.press('Escape');
  log(`8: ${navn}: avbrutt valg endrer ingenting`, await gruppe() === for_, await gruppe());

  // Opp og ned igjen: menyen kommer og går, draget fortsetter.
  await loft('#board .card[data-id="L1"] .card-title');
  await G.travel(p, async () => ({ x: 150, y: 20 }), touch);
  await p.waitForFunction(() => document.documentElement.classList.contains('menu-open'), null, { timeout: 3000, polling: 50 }).catch(() => {});
  const varOppe = await shown(p);
  await G.travel(p, async () => ({ x: 150, y: 420 }), touch);
  await p.waitForTimeout(100);
  log(`8: ${navn}: trekker man seg ned igjen, foldes den inn`, varOppe && !(await shown(p)) && await p.locator('[data-dnd-dragging]').count() === 1);
  await slutt();

  // Et listepunkt har ingenting i menyen å gjøre.
  await F.seed(p);
  await korte();
  await loft('#board .item[data-id="I0-3"] .item-text');
  const vh = p.viewportSize().height;
  const rullet = async (cond) => { await p.waitForFunction(cond, null, { timeout: 6000, polling: 50 }).catch(() => {}); return p.evaluate(() => scrollY); };
  await G.travel(p, { x: 150, y: vh - 8 }, touch);
  const nede = await rullet(() => scrollY > 150);
  log(`8: ${navn}: auto-rullingen virker nedover`, nede > 150, nede);
  await G.travel(p, { x: 150, y: 20 }, touch);
  const oppe = await rullet(() => scrollY === 0);
  log(`8: ${navn}: … og helt opp igjen`, oppe === 0, oppe);
  await p.waitForTimeout(400);                 // fraværsbevis: godt over pausen
  log(`8: ${navn}: et listepunkt øverst åpner den ikke`, !(await shown(p)));
  await slutt();

  // Uten en annen mappe er det ingenting å sikte på.
  await F.seed(p);
  await p.evaluate(() => { __huskis.state.universes[0].groups.length = 1; });
  await korte();
  await loft('#board .card[data-id="L1"] .card-title');
  await G.travel(p, { x: 150, y: 20 }, touch);
  await p.waitForTimeout(400);                 // fraværsbevis: her åpnes den ellers
  const lukket = !(await shown(p));
  await G.travel(p, () => F.at(p, '#nav-crumb'), touch);
  log(`8: ${navn}: uten en annen mappe åpnes den ikke, og det skjulte målet er dødt`,
    lukket && !(await shown(p)) && !(await p.evaluate(() => document.getElementById('nav-crumb').classList.contains('drop-target'))));
  await slutt();
  const orden = await p.evaluate(() => __huskis.state.universes[0].groups[0].cards.slice().sort((x, y) => x.pos - y.pos).map((c) => c.id));
  log(`8: ${navn}: slippet øverst er et vanlig slipp (lista ble den første)`, orden[0] === 'L1', orden);
  log(`ingen JS-feil (${navn})`, p.errs.length === 0, p.errs);
  await p.context().close();
}

async function safeArea(b) {
  const p = await F.open(b, { viewport: MOBILE, mobile: true, settings: Object.assign({ 'huskis-scale': '80' }, ON) });
  const s = await p.context().newCDPSession(p);
  await s.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34, right: 10 } });
  await p.evaluate(() => window.dispatchEvent(new Event('resize')));
  await p.waitForTimeout(200);
  const tog = await F.box(p, '#menu-toggle'), kort = await F.box(p, '#board .card');
  log('11: ≡ går klar av statusfeltet og hakket i 80 %', Math.abs(tog.y - 47 - 12 * 0.8) < 1 && tog.x + tog.width <= 380, tog);
  log('11: ≡ er fortsatt minst 44 px på skjermen', tog.width >= 43.9, tog.width);
  log('11: første kort begynner rett under ≡', kort.y >= tog.y + tog.height + 8 && kort.y < tog.y + tog.height + 20, [tog, kort]);

  // 10: notat-editoren
  await openMenu(p);
  await p.locator('#tab-notes').click();
  await p.evaluate(() => { __huskis.addNoteProject(); __huskis.addNote(); });
  await p.locator('#note-editor').waitFor({ state: 'visible' });
  await ro(p);
  log('10: ingen ≡ over fullskjermsredigeringen', !(await toggle(p).isVisible()) && !(await shown(p)));
  await p.evaluate(() => __huskis.closeNoteEditor());
  await ro(p);
  log('10: … og den er tilbake når notatet lukkes', await toggle(p).isVisible() && !(await shown(p)));
  log('ingen JS-feil (sikker sone)', p.errs.length === 0, p.errs);
  await p.context().close();
}

async function snarveier(b, mobil) {
  const navn = mobil ? 'telefon' : 'desktop';
  const p = await F.open(b, { viewport: mobil ? MOBILE : { width: 1200, height: 900 }, mobile: mobil });
  const knapp = (n) => p.locator(`#quick-btns [data-quick="${n}"]`);
  const bryter = (n) => p.locator(`[data-quick-toggle="${n}"]`);
  const synlige = async () => (await Promise.all(['search', 'favorites'].map(async (n) => await knapp(n).isVisible() ? n : ''))).join('');
  const L = (t, ok, x) => log(`12: ${navn}: ${t}`, ok, x);

  await F.openAppearance(p);
  L('bryterne er av og avskrudd når menyen står framme', await bryter('search').isDisabled() && await bryter('favorites').isDisabled());
  const hint = () => p.locator('#quick-hint').textContent();
  L('… og det står hva de krever', await hint() === 'Krever «Skjul toppmenyen automatisk».', await hint());
  await p.locator('#autohide-toggle').click();
  await ro(p);
  L('når de kan brukes, står det hvor knappene kommer', /til venstre for ≡/.test(await hint()), await hint());
  L('av er standard også når menyen skjules', await synlige() === '');
  await bryter('favorites').click();
  L('favorittbryteren viser bare favorittknappen', await synlige() === 'favorites' && await bryter('favorites').getAttribute('aria-checked') === 'true', await synlige());
  await bryter('search').click();
  await bryter('favorites').click();
  L('søkebryteren viser bare søkeknappen', await synlige() === 'search', await synlige());
  await bryter('favorites').click();
  await p.locator('#autohide-toggle').click();
  L('knappene er borte når menyen står framme', await synlige() === '');
  await p.locator('#autohide-toggle').click();
  L('… og valget er husket når den skjules igjen', await synlige() === 'searchfavorites');
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  await ro(p);

  for (const [bredde, skala] of mobil ? [[390, 100], [320, 130], [320, 70]] : [[1200, 100]]) {
    await p.setViewportSize({ width: bredde, height: 780 });
    await p.evaluate((v) => HUSKIS_DISPLAY.setScale(v), skala);
    await p.waitForTimeout(100);
    const m = [];
    for (const s of ['[data-quick="search"]', '[data-quick="favorites"]', '#menu-toggle', '#board .card']) m.push(await F.box(p, s));
    const [s, f, t, k] = m;
    L(`søk, favoritter og ≡ på rad, minst 44 px, over første kort (${bredde} px, ${skala} %)`,
      s.x >= 0 && s.x + s.width < f.x && f.x + f.width < t.x && Math.abs(s.y - t.y) < 1 && Math.abs(f.y - t.y) < 1 &&
      [s, f, t].every((r) => r.width >= 43.9 && r.height >= 43.9 && r.y + r.height < k.y), m);
  }
  await p.evaluate(() => HUSKIS_DISPLAY.setScale(100));
  if (mobil) await p.setViewportSize(MOBILE);

  for (const [n, modal, navnet] of [['search', '#search-modal', 'Søk'], ['favorites', '#favorites-modal', 'Åpne favorittene']]) {
    L(`${n} har navnet sitt`, await knapp(n).getAttribute('aria-label') === navnet, await knapp(n).getAttribute('aria-label'));
    await knapp(n).click();
    L(`${n} åpner vinduet sitt uten menyen`, await p.locator(modal).isVisible() && !(await isOpen(p)));
    await p.keyboard.press('Escape');
    await p.waitForTimeout(100);
    L(`${n} får fokus tilbake`, !(await p.locator(modal).isVisible()) &&
      await p.evaluate(() => document.activeElement.dataset.quick || document.activeElement.id) === n);
  }
  await openMenu(p);
  L('de viker for den åpne menyen', await synlige() === '' && await p.locator('#search-btn').isVisible());
  await openMenu(p);
  L('… og er tilbake når den lukkes', await synlige() === 'searchfavorites');
  await p.evaluate(() => { document.getElementById('tab-notes').click(); __huskis.addNoteProject(); __huskis.addNote(); });
  await p.locator('#note-editor').waitFor({ state: 'visible' });
  L('borte over notat-editoren', await synlige() === '');
  await p.evaluate(() => {
    __huskis.closeNoteEditor();
    document.getElementById('tab-recipes').click(); const b = __huskis.addRecipeBook(); __huskis.addRecipe(b.id);
  });
  await p.locator('#recipe-view').waitFor({ state: 'visible' });
  L('borte over oppskriftsvisningen', await synlige() === '');
  await p.evaluate(() => { __huskis.closeRecipe(); __huskis.tour.start(); });
  await ro(p);
  L('borte under demonstrasjonen', await synlige() === '' && await shown(p));
  await p.evaluate(() => __huskis.tour.skipAll());
  await ro(p);
  L('… og tilbake etterpå', await synlige() === 'searchfavorites');
  await p.reload();
  await p.waitForFunction(() => window.__huskis && __huskis.authUser && __huskis.lastMy, null, { polling: 100 });
  L('huskes etter omlasting', await synlige() === 'searchfavorites');
  await p.evaluate(() => __huskis.logout());
  await p.waitForFunction(() => document.body.classList.contains('no-auth'), null, { polling: 100 });
  L('borte på innloggingsskjermen', await synlige() === '');
  log(`ingen JS-feil (snarveier, ${navn})`, p.errs.length === 0, p.errs);
  await p.context().close();
}

(async () => {
  const b = await F.chromium.launch();
  await Promise.all([basics(b), drag(b, true, 100), drag(b, true, 80), drag(b, false, 80), safeArea(b),
    snarveier(b, true), snarveier(b, false)]);
  await b.close();
  F.finish();
})().catch((e) => { console.error(e); process.exit(1); });
