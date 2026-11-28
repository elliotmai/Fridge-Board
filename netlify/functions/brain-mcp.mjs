/*
 * Hive Brain connector for claude.ai: an MCP server, and the OAuth sign-in
 * claude.ai uses to connect it. See netlify/lib/brainMcp.mjs.
 *
 * Add it in claude.ai as a custom connector at https://<Hive>/api/brain/mcp.
 *
 * Environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, HIVE_SIGNING_KEY.
 */
import { json } from '../lib/shared.mjs';
import { admin } from '../lib/household.mjs';
import { brainCaller } from '../lib/brain.mjs';
import { route } from '../lib/brainMcp.mjs';
import { signingKey } from '../lib/screens.mjs';

export default async (req) => {
  const a = admin();
  if (!a) return json(503, { error: 'Supabase is not set up on this site' });
  return route(req, { secret: signingKey(), call: brainCaller(a) });
};

export const config = {
  path: [
    '/api/brain/mcp',
    '/api/brain/oauth/*',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/*',
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/*',
  ],
};
