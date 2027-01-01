/*
  Ren node-test: OPPSKRIFTENES LOGIKK (recipe-core.js, docs/oppskrifter.md).

  Dekker:
     1. Mengder: heltall, desimaler med komma og punktum, brøker, blandede tall
        og spenn tolkes til tall — og en mengde som ikke er et tall blir stående
        som tekst.
     2. En hel ingredienslinje i ett felt («2 dl melk») deles i mengde, enhet
        og navn — og et ukjent ord etter mengden er en del av navnet.
     3. Porsjonsskalering: faktoren er valgt / opprinnelig, brøkstil svarer i
        brøk, desimaler rundes lesbart, spenn skaleres i begge ender, og en
        mengde uten tall rører seg aldri, og en mengde som finnes vises aldri
        som «0». Det LAGREDE tallet endres ikke.
     4. Underinndelingene: ny linje på hovednivået, første underinndeling gjør
        eksisterende linjer til «Øvrige», «Øvrige» forsvinner når den er tom og
        går tilbake til hovednivået når den blir den eneste.
     5. Oppløsning sletter aldri innhold og bevarer rekkefølgen — både når den
        oppløste var den eneste og når det finnes andre.
     6. Sletting av en underinndeling kan angres; flytting skjer bare innenfor
        samme seksjon; stegnummereringen er per gruppe.
     7. Normaliseringen: ukjente felter kastes, duplikat-id-er får nye, og
        søketeksten har alt det lesbare.
     9. Summen på tvers av oppskrifter: enheter av samme slag regnes om, vekt og
        volum blandes ikke, spenn summeres i begge ender.
     8. Tre-veis fletting (samtidige endringer): ulike linjer og ulike felt
        overlever begge, nye linjer fra begge kommer med der de ble satt inn,
        en endring vinner over en sletting, en konflikt i samme felt beholder
        begge versjonene (samme id på alle enheter, aldri laget på nytt),
        underinndelinger, rekkefølge, beskrivelse og porsjoner — og to like
        versjoner gir den samme tilbake.

  Kjør:
    node tests/recipe-core.test.js
*/
'use strict';
const R = require('../recipe-core.js');

const results = [];
const log = (n, ok, x = '') => {
  results.push(ok);
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x ? ' (' + x + ')' : ''));
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- 1. Tolking av mengder ----
const cases = [
  ['2', { q: 2, q2: null, f: 0 }],
  ['2,5', { q: 2.5, q2: null, f: 0 }],
  ['2.5', { q: 2.5, q2: null, f: 0 }],
  [',5', { q: 0.5, q2: null, f: 0 }],
  ['1/2', { q: 0.5, q2: null, f: 1 }],
  ['½', { q: 0.5, q2: null, f: 1 }],
  ['1 1/2', { q: 1.5, q2: null, f: 1 }],
  ['1½', { q: 1.5, q2: null, f: 1 }],
  ['2-3', { q: 2, q2: 3, f: 0 }],
  ['2 – 3', { q: 2, q2: 3, f: 0 }],
  ['½-1', { q: 0.5, q2: 1, f: 1 }],
];
cases.forEach(([s, want]) => {
  const got = R.parseAmount(s);
  log('tolker «' + s + '»', eq(got, want), JSON.stringify(got));
});
log('tom mengde er ingen mengde', R.parseAmount('  ') === null);
log('en mengde som ikke er et tall blir tekst', eq(R.parseAmount('en klype'), { qs: 'en klype' }));
log('null i nevneren er ikke et tall', eq(R.parseAmount('1/0'), { qs: '1/0' }));
log('et baklengs spenn er ikke et spenn', eq(R.parseAmount('3-2'), { qs: '3-2' }));

// ---- 2. Hel linje i ett felt ----
const l1 = R.parseIngredientLine('2 dl melk');
log('«2 dl melk» → 2 / dl / melk', l1.q === 2 && l1.u === 'dl' && l1.t === 'melk', JSON.stringify(l1));
const l2 = R.parseIngredientLine('3 egg');
log('«3 egg» → 3 / – / egg (egg er ikke en enhet)', l2.q === 3 && l2.u === '' && l2.t === 'egg', JSON.stringify(l2));
const l3 = R.parseIngredientLine('salt etter smak');
log('«salt etter smak» har ingen mengde', l3.q === null && l3.t === 'salt etter smak', JSON.stringify(l3));
const l4 = R.parseIngredientLine('1 1/2 ts bakepulver');
log('«1 1/2 ts bakepulver» → 1,5 i brøkstil', l4.q === 1.5 && l4.f === 1 && l4.u === 'ts' && l4.t === 'bakepulver',
  JSON.stringify(l4));

// ---- 3. Porsjonsskalering ----
const k = R.scaleFactor(4, 6);
log('faktoren er valgt / opprinnelig', k === 1.5, String(k));
log('uten opprinnelig antall er faktoren 1', R.scaleFactor(null, 6) === 1 && R.scaleFactor(0, 6) === 1);
const half = { q: 0.5, q2: null, f: 1, qs: '', u: 'ts', t: 'salt' };
log('½ ts × 1,5 = ¾ ts (brøkstil)', R.formatAmount(half, k, ',') === '¾', R.formatAmount(half, k, ','));
log('½ ts × 3 = 1½', R.formatAmount(half, 3, ',') === '1½', R.formatAmount(half, 3, ','));
log('⅓ × 2 = ⅔', R.formatAmount({ q: 1 / 3, f: 1 }, 2, ',') === '⅔', R.formatAmount({ q: 1 / 3, f: 1 }, 2, ','));
const grams = { q: 500, q2: null, f: 0, qs: '', u: 'g', t: 'mel' };
log('500 g × 2/3 = 333 g (avrundet lesbart)', R.formatAmount(grams, 2 / 3, ',') === '333',
  R.formatAmount(grams, 2 / 3, ','));
const dl = { q: 2.5, q2: null, f: 0, u: 'dl' };
log('2,5 dl × 1,5 = 3,75 dl (komma)', R.formatAmount(dl, 1.5, ',') === '3,75', R.formatAmount(dl, 1.5, ','));
log('… og 3.75 på engelsk', R.formatAmount(dl, 1.5, '.') === '3.75');
log('uskalert vises det som ble skrevet', R.formatAmount({ q: 0.125, f: 0 }, 1, ',') === '0,125');
const range = { q: 2, q2: 3, f: 0 };
log('spenn skaleres i begge ender', R.formatAmount(range, 2, ',') === '4–6', R.formatAmount(range, 2, ','));
const pinch = { q: null, qs: 'en klype', u: '', t: 'salt' };
log('en mengde uten tall rører seg aldri', R.formatAmount(pinch, 3, ',') === 'en klype');
log('en ingrediens uten mengde vises uendret', R.ingredientText({ q: null, qs: '', u: '', t: 'salt etter smak' }, 2, ',') === 'salt etter smak');
log('det lagrede tallet endres ikke av skaleringen', grams.q === 500 && half.q === 0.5);
/* Fasit regnet for hånd: ⅛ × 1/10 = 0,0125 ≈ 0,01 og 0,5 × 1/200 = 0,0025 —
   en mengde som finnes, skal aldri vises som «0». */
log('⅛ ts skalert til en tidel er 0,01, ikke «0» (brøkstil)',
  R.formatAmount({ q: 1 / 8, f: 1 }, 0.1, ',') === '0,01', R.formatAmount({ q: 1 / 8, f: 1 }, 0.1, ','));
log('0,5 g skalert til 1/200 er 0,0025, ikke «0»',
  R.formatAmount({ q: 0.5, f: 0 }, 1 / 200, ',') === '0,0025', R.formatAmount({ q: 0.5, f: 0 }, 1 / 200, ','));
log('en mengde på null forblir 0', R.formatAmount({ q: 0, f: 0 }, 2, ',') === '0');
log('en brøk som ikke er nær en pen brøk vises som desimaltall',
  R.formatAmount({ q: 1, f: 1 }, 0.29, ',') === '0,29', R.formatAmount({ q: 1, f: 1 }, 0.29, ','));

// ---- 4. Underinndelingene og «Øvrige» ----
let doc = R.emptyRecipe();
const a = R.addLine(doc, 'ing', null, { q: 2, u: 'dl', t: 'melk' });
R.addLine(doc, 'ing', null, { q: 3, t: 'egg' });
let g = R.groups(doc, 'ing');
log('uten underinndelinger: linjene står rett under hovedoverskriften',
  g.length === 1 && !g[0].other && g[0].name === null && g[0].items.length === 2);
const saus = R.addSub(doc, 'ing', 'Saus');
g = R.groups(doc, 'ing');
log('første underinndeling: eksisterende linjer blir «Øvrige», sist',
  g.length === 2 && g[0].id === saus.id && g[1].other && g[1].items.length === 2);
const smør = R.addLine(doc, 'ing', saus.id, { q: 50, u: 'g', t: 'smør' });
const ny = R.addLine(doc, 'ing', null, { t: 'pepper' });
g = R.groups(doc, 'ing');
log('ny linje på hovednivået med underinndelinger havner i «Øvrige»',
  g[1].other && g[1].items.map((l) => l.id).includes(ny.id));
// Tøm «Øvrige» (flytt alt inn i Saus): den forsvinner av seg selv.
[...doc.ing.items].forEach((l) => R.moveLine(doc, 'ing', l.id, saus.id));
g = R.groups(doc, 'ing');
log('«Øvrige» forsvinner når den blir tom', g.length === 1 && g[0].id === saus.id && g[0].items.length === 4);

// ---- 5. Oppløsning ----
const deig = R.addSub(doc, 'ing', 'Deig');
R.addLine(doc, 'ing', deig.id, { t: 'mel' });
R.addLine(doc, 'ing', null, { t: 'løs' });      // i «Øvrige»
const før = R.lineCount(doc, 'ing');
const lesestrøm = () => R.groups(doc, 'ing').flatMap((x) => x.items.map((l) => l.t));
const strømFør = lesestrøm();
R.dissolveSub(doc, 'ing', saus.id);              // det finnes andre → til «Øvrige»
g = R.groups(doc, 'ing');
log('oppløsning med andre igjen: linjene går til «Øvrige», ingen tapt',
  R.lineCount(doc, 'ing') === før && g.length === 2 && g[0].id === deig.id && g[1].other &&
  g[1].items.length === 5, JSON.stringify(g.map((x) => [x.name, x.items.length])));
log('… og rekkefølgen i «Øvrige» bevares (den oppløstes linjer først)',
  eq(g[1].items.map((l) => l.t), ['smør', 'melk', 'egg', 'pepper', 'løs']),
  JSON.stringify(g[1].items.map((l) => l.t)));
R.dissolveSub(doc, 'ing', deig.id);              // den siste ekte → «Øvrige» blir eneste → hovednivå
g = R.groups(doc, 'ing');
log('når «Øvrige» blir eneste gjenværende, oppløses den: alt står på hovednivået',
  g.length === 1 && !g[0].other && g[0].name === null && g[0].items.length === før,
  JSON.stringify(g.map((x) => [x.name, x.other, x.items.length])));
log('rekkefølgen i lesestrømmen er den samme som før oppløsningene',
  eq(lesestrøm(), ['mel'].concat(strømFør.filter((t) => t !== 'mel'))), JSON.stringify(lesestrøm()));
log('ingen linje forsvant (smør og melk er der)',
  !!R.locate(doc, 'ing', smør.id) && !!R.locate(doc, 'ing', a.id));

// ---- 6. Sletting, angring, flytting og nummerering ----
const s1 = R.addSub(doc, 'ing', 'Topping');
R.addLine(doc, 'ing', s1.id, { t: 'ost' });
const removed = R.deleteSub(doc, 'ing', s1.id);
log('sletting tar underinndelingen OG linjene', !R.findSub(doc, 'ing', s1.id) &&
  !R.groups(doc, 'ing').some((x) => x.items.some((l) => l.t === 'ost')));
R.restoreSub(doc, 'ing', removed);
log('… og kan angres', !!R.findSub(doc, 'ing', s1.id) && R.findSub(doc, 'ing', s1.id).items[0].t === 'ost');
const st = R.addLine(doc, 'step', null, { t: 'Rør' });
log('en ingrediens kan ikke flyttes inn blant stegene',
  R.moveLine(doc, 'step', a.id, null) === false && !!R.locate(doc, 'ing', a.id));
log('en underinndeling i ingrediensene finnes ikke i fremgangsmåten', R.findSub(doc, 'step', s1.id) === null);
const forb = R.addSub(doc, 'step', 'Forberedelse');
R.addLine(doc, 'step', forb.id, { t: 'Skjær' });
R.addLine(doc, 'step', forb.id, { t: 'Varm' });
g = R.groups(doc, 'step');
log('stegene grupperes slik at nummereringen kan starte på 1 i hver gruppe',
  g.length === 2 && g[0].items.length === 2 && g[1].other && g[1].items[0].id === st.id);
R.moveSub(doc, 'ing', s1.id, 0);
log('underinndelinger kan omorganiseres', doc.ing.subs[0].id === s1.id);
R.moveLine(doc, 'ing', a.id, s1.id, 0);
log('en linje kan flyttes til en plass i en annen underinndeling',
  R.findSub(doc, 'ing', s1.id).items[0].id === a.id);

// ---- 6b. Ett steg opp/ned (tilgjengelig flytting uten dra-og-slipp) ----
{
  const d = R.emptyRecipe();
  const u1 = R.addSub(d, 'step', 'Deig');
  const u2 = R.addSub(d, 'step', 'Fyll');
  const x = R.addLine(d, 'step', u1.id, { t: 'x' });
  const y = R.addLine(d, 'step', u1.id, { t: 'y' });
  const z = R.addLine(d, 'step', null, { t: 'z' });
  const order = () => d.step.subs.map((u) => u.items.map((l) => l.t).join('')).concat(d.step.items.map((l) => l.t).join('')).join('|');
  log('et steg ned bytter plass med naboen i samme liste',
    eq(R.stepLine(d, 'step', x.id, 1), { pos: 2, total: 3 }) && order() === 'yx||z', order());
  log('i kanten av lista går linjen først i den neste (også en tom gruppe)',
    eq(R.stepLine(d, 'step', x.id, 1), { pos: 2, total: 3 }) && order() === 'y|x|z', order());
  R.stepLine(d, 'step', x.id, 1);
  log('fra siste gruppe går den over til hovednivået', order() === 'y||xz', order());
  log('ytterst i seksjonen står den stille (false)', R.stepLine(d, 'step', z.id, 1) === false &&
    R.stepLine(d, 'step', y.id, -1) === false);
  R.stepLine(d, 'step', x.id, -1);
  log('et steg opp fra hovednivået legger den SIST i forrige gruppe', order() === 'y|x|z', order());
  log('en gruppe flyttes ett steg blant gruppene', eq(R.stepSub(d, 'step', u2.id, -1), { pos: 1, total: 2 }) &&
    d.step.subs[0].id === u2.id && R.stepSub(d, 'step', u2.id, -1) === false);
}

log('en linje er tom bare når den ikke har noe i seg',
  R.isEmptyLine('step', { t: '  ' }) && !R.isEmptyLine('step', { t: 'x' }) &&
  R.isEmptyLine('ing', { q: null, qs: '', u: ' ', t: '' }) &&
  !R.isEmptyLine('ing', { q: 2, qs: '', u: '', t: '' }) && !R.isEmptyLine('ing', { q: null, qs: 'en klype', u: '', t: '' }));

// ---- 7. Normalisering og søketekst ----
const raw = {
  v: 1, desc: 'Godt', serv: 4, hack: '<script>',
  ing: { items: [{ id: 'x', q: 'tre', t: 'egg', evil: 1 }, { id: 'x', q: 2, q2: 1, u: 'dl', t: 'melk' }], subs: 'nei' },
  step: { items: [{ id: 's', t: 42 }], subs: [{ id: 's', name: 'Del', items: [{ t: 'Steg' }] }] },
};
const clean = R.sanitizeRecipe(raw);
log('ukjente felter kastes', !('hack' in clean) && !('evil' in clean.ing.items[0]));
log('en ikke-numerisk mengde blir null, et baklengs spenn blir et enkelt tall',
  clean.ing.items[0].q === null && clean.ing.items[1].q === 2 && clean.ing.items[1].q2 === null);
log('duplikat-id-er får hver sin', clean.ing.items[0].id !== clean.ing.items[1].id &&
  clean.step.subs[0].id !== clean.step.items[0].id);
log('feil typer blir tomme, ikke krasj', clean.step.items[0].t === '' && Array.isArray(clean.ing.subs));
log('et tomt eller ødelagt dokument blir et tomt dokument',
  eq(R.sanitizeRecipe(null).ing, { items: [], subs: [] }) && R.sanitizeRecipe([1]).serv === null);
const text = R.recipeText(R.sanitizeRecipe({ desc: 'Rask middag', ing: { items: [{ q: 2, u: 'dl', t: 'fløte' }] },
  step: { subs: [{ name: 'Saus', items: [{ t: 'Kok opp' }] }] } }), ',');
log('søketeksten har beskrivelse, ingredienser, overskrifter og steg',
  /Rask middag/.test(text) && /2 dl fløte/.test(text) && /Saus/.test(text) && /Kok opp/.test(text), JSON.stringify(text));

// ---- 8. Tre-veis fletting (samtidige endringer) ----
// Fasiten er skrevet for hånd: hva en kokk ville ventet at sto igjen.
const I = (id, q, u, t) => ({ id, q, q2: null, f: 0, qs: '', u, t });
const S = (id, t) => ({ id, t });
const mk = (o) => R.sanitizeRecipe(Object.assign({ desc: '', serv: 4, ing: { items: [], subs: [] }, step: { items: [], subs: [] } }, o));
const names = (list) => list.map((l) => l.t);
const base = mk({
  desc: 'Middag',
  ing: { items: [I('a', 2, 'dl', 'melk'), I('b', 3, '', 'egg'), I('c', 1, 'ts', 'salt')], subs: [] },
  step: { items: [S('s1', 'Visp'), S('s2', 'Stek')], subs: [] },
});
const clone = (x) => JSON.parse(JSON.stringify(x));

{
  // To personer endrer hver sin linje.
  const a = clone(base); a.ing.items[0].q = 3;            // 3 dl melk
  const b = clone(base); b.step.items[1].t = 'Stek gyllen';
  const m = R.mergeRecipe(base, a, b);
  log('endringer i ulike linjer overlever begge',
    m.ing.items[0].q === 3 && m.step.items[1].t === 'Stek gyllen' && m.ing.items.length === 3,
    JSON.stringify(m.ing.items[0]) + ' ' + JSON.stringify(m.step.items));
  log('flettingen er lik uansett hvem som fletter, når den samme vinner',
    eq(R.mergeRecipe(base, a, b), R.mergeRecipe(base, b, a)));
}
{
  // Mengde og navn i den SAMME linjen, på hver sin side: begge tas med.
  const a = clone(base); a.ing.items[0].q = 3;
  const b = clone(base); b.ing.items[0].t = 'havremelk';
  const m = R.mergeRecipe(base, a, b);
  log('ulike felt i samme linje flettes', m.ing.items.length === 3 &&
    m.ing.items[0].q === 3 && m.ing.items[0].t === 'havremelk' && m.ing.items[0].u === 'dl');
}
{
  // Begge legger til en linje, på ulike steder.
  const a = clone(base); a.ing.items.splice(1, 0, I('n1', 200, 'g', 'mel'));
  const b = clone(base); b.ing.items.push(I('n2', null, '', 'pepper'));
  const m = R.mergeRecipe(base, a, b);
  log('nye linjer fra begge kommer med, der de ble satt inn',
    eq(names(m.ing.items), ['melk', 'mel', 'egg', 'salt', 'pepper']), JSON.stringify(names(m.ing.items)));
}
{
  // Den ene sletter, den andre endrer en annen linje.
  const a = clone(base); a.ing.items.splice(2, 1);           // salt borte
  const b = clone(base); b.ing.items[1].q = 4;               // 4 egg
  const m = R.mergeRecipe(base, a, b);
  log('en sletting og en endring andre steder gjelder begge',
    eq(names(m.ing.items), ['melk', 'egg']) && m.ing.items[1].q === 4);
}
{
  // Slettet på den ene siden, endret på den andre: endringen vinner.
  const a = clone(base); a.ing.items.splice(1, 1);           // egg slettet
  const b = clone(base); b.ing.items[1].q = 4;               // 4 egg
  const m = R.mergeRecipe(base, a, b);
  log('en endret linje overlever at den andre slettet den',
    eq(names(m.ing.items), ['melk', 'egg', 'salt']) && m.ing.items[1].q === 4);
}
{
  // Samme felt, ulik verdi: a vinner, b sin står rett under.
  const a = clone(base); a.ing.items[0].q = 3;
  const b = clone(base); b.ing.items[0].q = 2.5;
  const info = R.mergeRecipeInfo(base, a, b);
  const m = info.doc;
  log('en konflikt i samme linje beholder begge versjonene, vinneren først',
    m.ing.items.length === 4 && m.ing.items[0].id === 'a' && m.ing.items[0].q === 3 &&
    m.ing.items[1].q === 2.5 && m.ing.items[1].t === 'melk' && m.ing.items[1].id !== 'a' &&
    info.conflicts === 1 && info.lost === false, JSON.stringify(m.ing.items));
  const m2 = R.mergeRecipe(base, b, a);
  log('konfliktlinjen får samme id på alle enheter', m2.ing.items[1].id ===
    R.mergeRecipe(base, b, a).ing.items[1].id && m.ing.items[1].id === R.mergeRecipe(base, a, b).ing.items[1].id);
  log('en ny fletting mot resultatet lager ikke konfliktlinjen på nytt',
    eq(R.mergeRecipe(base, m, b), m), JSON.stringify(R.mergeRecipe(base, m, b).ing.items));
  const fjernet = clone(m); fjernet.ing.items.splice(1, 1);
  log('en konfliktlinje brukeren har fjernet, kommer ikke tilbake',
    eq(R.mergeRecipe(m, fjernet, m), fjernet));
}
{
  // En linje som er ny siden utgangspunktet, og som begge har endret: ingen
  // felles fortid, så a vinner, og b sin versjon meldes som tapt.
  const a = clone(base); a.ing.items.push(I('n1', 1, 'ss', 'smør'));
  const b = clone(base); b.ing.items.push(I('n1', null, '', ''));
  const info = R.mergeRecipeInfo(base, a, b);
  log('en ny linje som er ulik på de to sidene blir ikke doblet', info.doc.ing.items.length === 4 &&
    info.doc.ing.items[3].t === 'smør' && info.lost === true, JSON.stringify(info.doc.ing.items));
}
{
  // Underinndelinger: den ene lager en, den andre endrer en linje.
  const a = clone(base); a.ing.subs.push({ id: 'u1', name: 'Saus', items: [I('n1', 1, 'dl', 'fløte')] });
  const b = clone(base); b.ing.items[2].t = 'havsalt';
  const m = R.mergeRecipe(base, a, b);
  log('en ny underinndeling og en endret linje kommer begge med',
    m.ing.subs.length === 1 && m.ing.subs[0].name === 'Saus' && m.ing.subs[0].items[0].t === 'fløte' &&
    m.ing.items[2].t === 'havsalt');
}
{
  const withSub = mk({ ing: { items: [I('a', 2, 'dl', 'melk')], subs: [{ id: 'u1', name: 'Saus', items: [I('f', 1, 'dl', 'fløte')] }] } });
  // Den ene sletter underinndelingen, den andre legger en linje i den.
  const a = clone(withSub); a.ing.subs = [];
  const b = clone(withSub); b.ing.subs[0].items.push(I('g', 1, 'ss', 'smør'));
  const m = R.mergeRecipe(withSub, a, b);
  log('en underinndeling med en ny linje overlever at den andre slettet den — bare med det nye',
    m.ing.subs.length === 1 && eq(names(m.ing.subs[0].items), ['smør']), JSON.stringify(m.ing));
  // Den ene løser den opp, den andre endrer en linje i den.
  const c = clone(withSub); R.dissolveSub(c, 'ing', 'u1');
  const d = clone(withSub); d.ing.subs[0].items[0].q = 2;
  const m2 = R.mergeRecipe(withSub, c, d);
  log('oppløsning og endring: linjen står på hovednivået, endret',
    m2.ing.subs.length === 0 && eq(names(m2.ing.items), ['fløte', 'melk']) && m2.ing.items[0].q === 2,
    JSON.stringify(m2.ing));
  // Begge gir den nytt navn: a vinner, og b har tapt noe.
  const e = clone(withSub); e.ing.subs[0].name = 'Fløtesaus';
  const f = clone(withSub); f.ing.subs[0].name = 'Hvit saus';
  const info = R.mergeRecipeInfo(withSub, e, f);
  log('to nye navn på samme underinndeling: den nyeste vinner, og tapet meldes',
    info.doc.ing.subs[0].name === 'Fløtesaus' && info.lost === true);
}
{
  // Rekkefølgen: den ene stokker om, den andre legger til.
  const a = clone(base); a.ing.items = [a.ing.items[2], a.ing.items[0], a.ing.items[1]]; // salt, melk, egg
  const b = clone(base); b.ing.items.splice(1, 0, I('n1', 200, 'g', 'mel'));              // melk, mel, egg, salt
  const m = R.mergeRecipe(base, b, a);   // b vinner konflikter, men a er den som stokket om
  log('den som stokket om bestemmer rekkefølgen, og den nye linjen står etter naboen sin',
    eq(names(m.ing.items), ['salt', 'melk', 'mel', 'egg']), JSON.stringify(names(m.ing.items)));
  // En linje flyttet til en annen liste på den ene siden og endret på den andre.
  const withSub = mk({ ing: { items: [I('a', 2, 'dl', 'melk')], subs: [{ id: 'u1', name: 'Saus', items: [] }] } });
  const c = clone(withSub); R.moveLine(c, 'ing', 'a', 'u1', 0);
  const d = clone(withSub); d.ing.items[0].t = 'lettmelk';
  const m2 = R.mergeRecipe(withSub, c, d);
  log('flyttet på den ene siden og endret på den andre: begge deler',
    m2.ing.items.length === 0 && m2.ing.subs[0].items[0].t === 'lettmelk');
}
{
  // Beskrivelse og porsjoner.
  const a = clone(base); a.desc = 'Rask middag';
  const b = clone(base); b.desc = 'Middag for fire';
  const m = R.mergeRecipe(base, a, b);
  log('to nye beskrivelser blir begge stående', m.desc === 'Rask middag\n\nMiddag for fire', JSON.stringify(m.desc));
  const c = clone(base); c.serv = 6;
  const d = clone(base); d.desc = 'Ny tekst';
  const m2 = R.mergeRecipe(base, c, d);
  log('porsjoner og beskrivelse på hver sin side kommer begge med', m2.serv === 6 && m2.desc === 'Ny tekst');
  const e = clone(base); e.serv = 6;
  const f = clone(base); f.serv = 2;
  const info = R.mergeRecipeInfo(base, e, f);
  log('to ulike porsjonstall: den nyeste vinner, og tapet meldes', info.doc.serv === 6 && info.lost);
}
{
  // Likhet og idempotens: fasiten er den versjonen som er endret.
  const a = clone(base); a.ing.items[0].q = 3; a.ing.items.splice(1, 1); a.step.items.push(S('s3', 'Server'));
  log('uendret på den ene siden gir den andre siden uendret',
    eq(R.mergeRecipe(base, a, base), a) && eq(R.mergeRecipe(base, base, a), a));
  log('to like versjoner gir den samme versjonen', eq(R.mergeRecipe(base, a, a), a));
  // Uten utgangspunkt kan ingenting leses som slettet; en linje som er ulik
  // på de to sidene har ingen felles fortid: a vinner, og tapet meldes.
  const u = R.mergeRecipeInfo(null, a, base);
  log('uten utgangspunkt slettes ingenting, a vinner det som er ulikt, og tapet meldes',
    eq(names(u.doc.ing.items), ['melk', 'egg', 'salt']) && u.doc.ing.items[0].q === 3 && u.lost === true,
    JSON.stringify(u.doc.ing.items));
  log('et ødelagt dokument på én side krasjer ikke', R.mergeRecipe(base, 'tull', a).ing.items.length >= 0);
}
{
  // Mengde og enhet er ÉN verdi. Fasit regnet for hånd:
  //   base «2 dl melk», a «3 dl melk», b «2 l melk» → «3 dl melk» (a) og
  //   «2 l melk» som egen linje rett under — aldri «3 l melk».
  //   base «200 g smør», a «200 kg smør», b «100 g smør» → «200 kg» og «100 g».
  const b0 = mk({ ing: { items: [I('m', 2, 'dl', 'melk'), I('s', 200, 'g', 'smør')], subs: [] } });
  const a = clone(b0); a.ing.items[0].q = 3; a.ing.items[1].u = 'kg';
  const b = clone(b0); b.ing.items[0].u = 'l'; b.ing.items[1].q = 100;
  const k = R.mergeRecipeInfo(b0, a, b);
  const rows = k.doc.ing.items.map((l) => [l.q, l.u, l.t]);
  log('mengde mot enhet i samme linje er én konflikt: begge versjonene står, ingen blanding',
    eq(rows, [[3, 'dl', 'melk'], [2, 'l', 'melk'], [200, 'kg', 'smør'], [100, 'g', 'smør']])
    && k.conflicts === 2 && k.doc.ing.items[0].id === 'm' && k.doc.ing.items[2].id === 's', JSON.stringify(rows));
  // Mengde mot NAVN er fortsatt to felt: «3 dl melk» + «2 dl havremelk» → «3 dl havremelk».
  const c = clone(b0); c.ing.items[0].t = 'havremelk';
  const k2 = R.mergeRecipeInfo(b0, a, c);
  log('mengden og navnet i samme linje flettes fortsatt hver for seg',
    eq(k2.doc.ing.items.map((l) => [l.q, l.u, l.t]), [[3, 'dl', 'havremelk'], [200, 'kg', 'smør']]) && k2.conflicts === 0);
}
{
  // Grensene: to beskrivelser på 3000 tegn blir 3000 + 2 + 3000 > 5000 —
  // det som kuttes, er tapt fra dokumentet, og det skal meldes.
  const a = clone(base); a.desc = 'a'.repeat(3000);
  const b = clone(base); b.desc = 'b'.repeat(3000);
  const k = R.mergeRecipeInfo(base, a, b);
  log('en sammenslått beskrivelse over grensen kuttes, og kuttet meldes (cut + lost)',
    k.doc.desc.length === R.MAX.desc && k.cut === true && k.lost === true, k.doc.desc.length + ' ' + k.cut);
  // 300 nye ingredienser på hver side: 2 + 300 + 300 > 500.
  const many = (p) => Array.from({ length: 300 }, (_, i) => I(p + i, 1, '', p + i));
  const c = clone(base); c.ing.items = c.ing.items.concat(many('x'));
  const d = clone(base); d.ing.items = d.ing.items.concat(many('y'));
  const k2 = R.mergeRecipeInfo(base, c, d);
  const n2 = R.lineCount(k2.doc, 'ing');   // taket gjelder per hoveddel
  log('linjer over taket kuttes, og kuttet meldes', n2 === R.MAX.lines && k2.cut === true && k2.lost === true,
    n2 + ' ' + k2.cut);
  const e = clone(base); e.ing.items[0].q = 3;
  const f = clone(base); f.step.items.push(S('s9', 'Server'));
  const k3 = R.mergeRecipeInfo(base, e, f);
  log('en vanlig fletting kutter ingenting', k3.cut === false && k3.lost === false);
}

/* 9. Summen av ingredienser på tvers av oppskrifter. Fasiten er regnet for hånd. */
{
  const L = (q, u, t, from, x) => Object.assign({ q, q2: null, f: 0, qs: '', u, t, from }, x);
  const sum = (...l) => R.aggregateIngredients(l, ',').map((x) => [x.amount, x.amount_to, x.unit, x.name]);
  log('samme vare i ulike enheter av samme slag regnes om (2 dl + 1 l = 12 dl = 1,2 l)',
    eq(sum(L(2, 'dl', 'melk', 'A'), L(1, 'l', 'Melk', 'B')), [[1.2, undefined, 'l', 'melk']]),
    JSON.stringify(sum(L(2, 'dl', 'melk', 'A'), L(1, 'l', 'Melk', 'B'))));
  log('600 g + 0,5 kg = 1,1 kg, og 2 ss + 1 ts = 35 ml',
    eq(sum(L(600, 'g', 'mel'), L(0.5, 'kg', 'mel'), L(2, 'ss', 'olje'), L(1, 'ts', 'olje')),
      [[1.1, undefined, 'kg', 'mel'], [35, undefined, 'ml', 'olje']]),
    JSON.stringify(sum(L(600, 'g', 'mel'), L(0.5, 'kg', 'mel'), L(2, 'ss', 'olje'), L(1, 'ts', 'olje'))));
  log('vekt og volum av det samme blandes aldri, og ulike varer holdes fra hverandre',
    eq(sum(L(100, 'g', 'smør'), L(1, 'dl', 'smør'), L(50, 'g', 'mel')),
      [[100, undefined, 'g', 'smør'], [1, undefined, 'dl', 'smør'], [50, undefined, 'g', 'mel']]));
  log('spenn: 2–3 + 1 = 3–4',
    eq(sum(L(2, 'stk', 'egg', 'A', { q2: 3 }), L(1, 'stk', 'egg', 'B')), [[3, 4, 'stk', 'egg']]));
  const fri = R.aggregateIngredients([L(null, '', 'salt', 'A', { qs: 'litt' }), L(null, '', 'salt', 'B', { qs: 'litt' }),
    L(5, 'g', 'salt', 'B')], ',');
  log('en mengde uten tall summeres ikke, og hvor varen kommer fra følger med',
    fri.length === 2 && fri[0].text === 'litt salt' && eq(fri[0].from, ['A', 'B']) && fri[1].amount === 5 && eq(fri[1].from, ['B']),
    JSON.stringify(fri));
}

const ok = results.filter(Boolean).length;
console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
process.exit(ok === results.length ? 0 : 1);
