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
      return json({ ok: true, provider: config.provider, model: config.model, debug: env.DEBUG === 'true' }, 200, cors);
    }

    // Temporary diagnostic endpoint (enabled while DEBUG="true" in wrangler.toml):
    // runs three raw model probes and returns the unprocessed responses, so a
    // parsing or format problem can be diagnosed from a browser tab alone.
    if (url.pathname === '/api/debug') {
      if (env.DEBUG !== 'true') return json({ error: 'Not found' }, 404, cors);
      if (config.provider !== 'workersai' || !env.AI) {
        return json({ error: 'debug probes only apply to the workersai provider' }, 400, cors);
      }
      const baseMessages = [
        { role: 'system', content: 'You are a helpful assistant for a photography studio.' },
        { role: 'user', content: 'How much is a headshot session?' },
      ];
      const tools = [
        {
          name: 'submit_lead',
          description: 'Submit a lead to the team',
          parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
        },
      ];
      const probes = {};
      const run = async (label, req) => {
        try {
          probes[label] = await env.AI.run(config.model, req);
        } catch (err) {
          probes[label] = { threw: String(err?.message || err) };
        }
      };
      await run('plain', { messages: baseMessages, max_tokens: 200 });
      await run('withTools', { messages: baseMessages, tools, max_tokens: 200 });
      await run('toolRoundTrip', {
        messages: [
          ...baseMessages,
          {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'submit_lead', arguments: '{"name":"Test"}' } }],
          },
          { role: 'tool', tool_call_id: 'call_0', content: 'Lead submitted successfully.' },
        ],
        tools,
        max_tokens: 200,
      });
      return json({ model: config.model, probes }, 200, cors);
    }

    if (url.pathname === '/api/chat') {
      if (request.method !== 'POST') {
        return json({ error: 'Use POST' }, 405, cors);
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
