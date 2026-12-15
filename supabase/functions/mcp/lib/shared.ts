// Appens egen forretningslogikk, de SAMME filene som appen laster
// (generert av bygg-delt.mjs). Ingen parallelle implementasjoner her.
// deno-lint-ignore-file no-explicit-any
import Y from '../shared/yjs.mjs';
import noteCore from '../shared/note-core.mjs';
import recipeCore from '../shared/recipe-core.mjs';
import scheduleCore from '../shared/schedule-core.mjs';

(noteCore as any).useYjs(Y);

export const Yjs: any = Y;
export const N: any = noteCore;
export const R: any = recipeCore;
export const S: any = scheduleCore;
