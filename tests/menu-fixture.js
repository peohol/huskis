/*
  Felles for tester som går inn i de nestede menyene (docs/menus.md):
  kontomenyen og objektmenyene bruker den samme mekanikken (`createMenuNav`).

  Menyen er klar når ingenting glir og siden man gikk til, er den som vises.
*/
const settled = (p, id) => p.waitForFunction((want) => {
  if (document.querySelector('.menu-nav.is-sliding')) return false;
  return !want || [...document.querySelectorAll('.menu-page[data-page="' + want + '"]')]
    .some((el) => el.getClientRects().length > 0);
}, id || null, { timeout: 5000, polling: 30 });

// Trykk på raden som åpner undermenyen `id` i menyen som vises.
async function openSub(p, id) {
  await p.locator('.menu-page:not([hidden]) [data-nav="' + id + '"]:visible').click();
  await settled(p, id);
}
// Ett nivå tilbake med pilen i toppfeltet.
async function back(p) {
  await p.locator('.menu-page:not([hidden]) .menu-back:visible').click();
  await settled(p);
}

module.exports = { settled, openSub, back };
