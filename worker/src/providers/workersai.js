// Cloudflare Workers AI adapter. Runs entirely on the Cloudflare account the
// Worker is deployed to via the `AI` binding - no external API key needed.
// Same neutral interface as the other adapters - see providers/anthropic.js.

function toWorkersAIMessages(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.text });
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.text || '' };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.input) },
        }));
      }
      out.push(msg);
    } else if (m.role === 'toolResult') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    } else {
      throw new Error(`Unknown message role: ${m.role}`);
    }
  }
  return out;
}

// Workers AI models vary in how they report tool calls; normalize both the
// OpenAI-style {id, function: {name, arguments}} and the bare {name, arguments}
// shapes, with arguments arriving as either an object or a JSON string.
function normalizeToolCalls(raw) {
  return (raw || []).map((c, i) => {
    const name = c.function?.name || c.name;
    let args = c.function?.arguments ?? c.arguments ?? c.parameters ?? {};
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        args = {};
      }
    }
    return { id: c.id || `call_${i}`, name, input: args };
  });
}

// Responses differ by model generation: classic {response, tool_calls},
// response nested as an object, or OpenAI-style {choices: [{message}]}.
function parseResult(data) {
  if (typeof data === 'string') return { text: data, rawCalls: [] };

  const choice = data.choices?.[0]?.message;
  if (choice) {
    return { text: typeof choice.content === 'string' ? choice.content : '', rawCalls: choice.tool_calls };
  }

  let text = '';
  if (typeof data.response === 'string') text = data.response;
  else if (typeof data.response?.content === 'string') text = data.response.content;
  else if (typeof data.result?.response === 'string') text = data.result.response;

  const rawCalls = data.tool_calls ?? data.response?.tool_calls ?? data.result?.tool_calls;
  return { text, rawCalls };
}

export async function complete({ system, messages, tools, config, env }) {
  if (!env.AI) {
    throw new Error('Workers AI binding "AI" is not configured - add [ai] binding = "AI" to wrangler.toml');
  }

  const data = await env.AI.run(config.model, {
    messages: toWorkersAIMessages(system, messages),
    // Native Workers AI tool shape ({name, description, parameters}) - the
    // documented format for AI.run function calling.
    tools: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema })),
    max_tokens: 1024,
  });

  const { text, rawCalls } = parseResult(data);
  const toolCalls = normalizeToolCalls(rawCalls);

  if (!text.trim() && !toolCalls.length) {
    // Surface the real shape in `wrangler tail` so this is debuggable in prod.
    console.warn('[intake-bot] workersai returned no text or tool calls; raw:', JSON.stringify(data)?.slice(0, 800));
  }

  return {
    text: text.trim(),
    toolCalls,
    stopReason: toolCalls.length ? 'tool_use' : 'stop',
  };
}
