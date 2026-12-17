// Huskis' MCP-server og OAuth-autorisasjonsserver (docs/mcp.md).
//
// Offentlig adresse: https://huskis.no/mcp — Vercel videresender
//   /mcp, /oauth/*, /.well-known/oauth-*  →  denne funksjonen.
// Funksjonen ser stien med `/mcp`-prefikset (og `/functions/v1/mcp` når den
// kalles direkte); prefikset skrelles av før rutingen.
import { authorize, authServerMetadata, issuer, protectedResourceMetadata, register, revoke, token } from './oauth.ts';
import { handleMcp } from './mcp.ts';
import { handleAppApi } from './appapi.ts';
import { CORS, json, logError } from './util.ts';
import './tools/index.ts';

function route(path: string): string {
  let p = path.replace(/^\/functions\/v1/, '');
  if (p === '/mcp' || p.startsWith('/mcp/')) p = p.slice(4);
  return p.replace(/\/+$/, '') || '/';
}

export async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const p = route(url.pathname);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    if (p === '/' || p === '/mcp') return await handleMcp(req);
    if (p.startsWith('/.well-known/oauth-protected-resource')) {
      return json(protectedResourceMetadata(await issuer()), 200, { 'Cache-Control': 'public, max-age=300' });
    }
    if (p.startsWith('/.well-known/oauth-authorization-server')) {
      return json(authServerMetadata(await issuer()), 200, { 'Cache-Control': 'public, max-age=300' });
    }
    if (p === '/oauth/authorize' && req.method === 'GET') return await authorize(req);
    if (p === '/oauth/token' && req.method === 'POST') return await token(req);
    if (p === '/oauth/register' && req.method === 'POST') return await register(req);
    if (p === '/oauth/revoke' && req.method === 'POST') return await revoke(req);
    if (p.startsWith('/api/')) return await handleAppApi(req, p.slice('/api/'.length));
    return json({ error: 'not_found' }, 404);
  } catch (e) {
    logError('mcp: uventet feil ' + p, e);
    return json({ error: 'server_error', error_description: 'Noe gikk galt på serveren.' }, 500);
  }
}


