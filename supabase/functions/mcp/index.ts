// Huskis' MCP-server og OAuth-autorisasjonsserver (docs/mcp.md).
// Rutingen står i lib/router.ts, så testene kan kalle den uten nettverk.
import { handler } from './lib/router.ts';

Deno.serve(handler);
