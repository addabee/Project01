import { loadConfig, corsHeaders } from './config.js';
import { handleChat } from './chat.js';

function json(payload, status, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export default {
  async fetch(request, env) {
    let config;
    try {
      config = loadConfig(env);
    } catch (err) {
      console.error('[intake-bot] config error:', err.message);
      return json({ error: 'Server misconfigured' }, 500);
    }

    const url = new URL(request.url);
    const cors = corsHeaders(config, request);
    if (cors === null) {
      return json({ error: 'Origin not allowed' }, 403);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === '/api/health') {
      return json({ ok: true, provider: config.provider, model: config.model }, 200, cors);
    }

    if (url.pathname === '/api/chat') {
      if (request.method !== 'POST') {
        return json({ error: 'Use POST' }, 405, cors);
      }
      // Guarded so the Worker still runs if the binding is removed; the
      // binding itself fails open on internal errors, per Cloudflare docs.
      if (env.CHAT_RATE_LIMIT) {
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        const { success } = await env.CHAT_RATE_LIMIT.limit({ key: ip });
        if (!success) {
          return json({ error: 'Too many messages - please wait a minute and try again.' }, 429, cors);
        }
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'Body must be JSON' }, 400, cors);
      }
      try {
        const { status, payload } = await handleChat(body, config, env);
        return json(payload, status, cors);
      } catch (err) {
        console.error('[intake-bot] chat error:', err.message);
        return json({ error: 'Something went wrong. Please try again.' }, 502, cors);
      }
    }

    // Anything else that reaches the Worker (static assets are served before
    // the Worker runs) gets a pointer to the demo.
    return json({ ok: true, hint: 'POST /api/chat, or open /demo.html' }, 200, cors);
  },
};
