/* ============================================================
   bygg-delt.mjs — gjør appens delte logikk importerbar for MCP-serveren.

   Appen laster `recipe-core.js`, `note-core.js`, `schedule-core.js` og
   Yjs-bundlet som KLASSISKE skript (docs/data-model.md). Edge-funksjonen er
   ES-moduler. I stedet for å holde kopier i repoet lager dette skriptet en
   tynn ES-modul rundt HVER av de samme filene, byte for byte, i `shared/`
   (ignorert av git):

     shared/recipe-core.mjs   = recipe-core.js som CommonJS → default-eksport
     shared/note-core.mjs     = note-core.js, likeså
     shared/schedule-core.mjs = schedule-core.js, likeså
     shared/yjs.mjs           = vendor/yjs-13.6.32.js → default-eksport `Yjs`

   Kjøres FØR deploy (release.yml) og før testene. Det er bare innpakning:
   ingen linje i den delte koden endres, så appen og serveren kjører
   nøyaktig den samme regelen (AGENTS.md, «Samme regel overalt»).

   Kjør:  deno run -A supabase/functions/mcp/bygg-delt.mjs
     (eller node supabase/functions/mcp/bygg-delt.mjs)
   ============================================================ */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HER = dirname(fileURLToPath(import.meta.url));
const ROT = join(HER, '..', '..', '..');
const UT = join(HER, 'shared');
mkdirSync(UT, { recursive: true });

const MERKE = '/* GENERERT av supabase/functions/mcp/bygg-delt.mjs — ikke rediger. */\n';

function commonjs(navn) {
  const kilde = readFileSync(join(ROT, navn), 'utf8');
  return MERKE + 'const module = { exports: {} };\n' + kilde
    + '\nexport default module.exports;\n';
}

const filer = {
  'recipe-core.mjs': commonjs('recipe-core.js'),
  'note-core.mjs': commonjs('note-core.js'),
  'schedule-core.mjs': commonjs('schedule-core.js'),
  'yjs.mjs': MERKE + readFileSync(join(ROT, 'vendor', 'yjs-13.6.32.js'), 'utf8')
    + '\nexport default Yjs;\n',
};
for (const [navn, innhold] of Object.entries(filer)) writeFileSync(join(UT, navn), innhold);
console.log('bygg-delt: ' + Object.keys(filer).join(', ') + ' → ' + UT);
