// Verktøykatalogen (docs/mcp.md, «Verktøy»). Rekkefølgen her er rekkefølgen
// klienten ser: lesing først, så endringer, så angring og innstillinger.
import { defineTools } from '../mcp.ts';
import { readTools } from './read.ts';
import { listTools } from './lists.ts';
import { ideaTools } from './ideas.ts';
import { docTools } from './docs.ts';
import { containerTools } from './containers.ts';
import { reminderTools } from './reminders.ts';
import { favoriteTools } from './favorites.ts';
import { metaTools } from './meta.ts';

defineTools([...readTools, ...listTools, ...ideaTools, ...docTools, ...containerTools, ...reminderTools, ...favoriteTools, ...metaTools]);
