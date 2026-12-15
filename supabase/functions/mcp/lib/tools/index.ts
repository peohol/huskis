// Verktøykatalogen (docs/mcp.md, «Verktøy»). Rekkefølgen her er rekkefølgen
// klienten ser: lesing først, så endringer, så angring og innstillinger.
import { defineTools } from '../mcp.ts';
import { readTools } from './read.ts';
import { listTools } from './lists.ts';

defineTools([...readTools, ...listTools]);
