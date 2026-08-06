// OpenAI Chat Completions adapter. Same neutral interface as the Anthropic
// adapter - see providers/anthropic.js for the message shapes.

const API_URL = 'https://api.openai.com/v1/chat/completions';

function toOpenAIMessages(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.text });
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.text || null };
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

export async function complete({ system, messages, tools, config, env }) {
  if (!env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is not set');
  }

  const body = {
    model: config.model,
    // max_tokens is deprecated and rejected by newer OpenAI models
    max_completion_tokens: 1024,
    messages: toOpenAIMessages(system, messages),
    tools: tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.input_schema },
    })),
    tool_choice: 'auto',
  };

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`OpenAI API error ${res.status}: ${detail.slice(0, 500)}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0];
  const msg = choice?.message || {};

  const toolCalls = (msg.tool_calls || []).map((c) => {
    let input = {};
    try {
      input = JSON.parse(c.function.arguments || '{}');
    } catch {
      // leave input empty; the tool handler will report missing fields
    }
    return { id: c.id, name: c.function.name, input };
  });

  return {
    text: (msg.content || '').trim(),
    toolCalls,
    stopReason: choice?.finish_reason || 'stop',
  };
}
