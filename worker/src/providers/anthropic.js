// Anthropic Messages API adapter.
//
// Neutral message shapes accepted by complete():
//   { role: 'user', text }
//   { role: 'assistant', text?, toolCalls?: [{ id, name, input }] }
//   { role: 'toolResult', toolCallId, content, isError? }
// Returns: { text, toolCalls: [{ id, name, input }], stopReason }

const API_URL = 'https://api.anthropic.com/v1/messages';

function toAnthropicMessages(messages) {
  return messages.map((m) => {
    if (m.role === 'user') {
      return { role: 'user', content: [{ type: 'text', text: m.text }] };
    }
    if (m.role === 'assistant') {
      const content = [];
      if (m.text) content.push({ type: 'text', text: m.text });
      for (const call of m.toolCalls || []) {
        content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
      }
      return { role: 'assistant', content };
    }
    if (m.role === 'toolResult') {
      return {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: m.toolCallId,
            content: m.content,
            ...(m.isError ? { is_error: true } : {}),
          },
        ],
      };
    }
    throw new Error(`Unknown message role: ${m.role}`);
  });
}

export async function complete({ system, messages, tools, config, env }) {
  if (!env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY is not set');
  }

  const body = {
    model: config.model,
    max_tokens: 2048,
    // Thinking is on by default on claude-opus-5; effort keeps latency and
    // verbosity appropriate for a chat widget.
    output_config: { effort: config.effort },
    // cache_control on the system block caches tools + system across turns.
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    // Server-side fallback: if a safety classifier declines the request, the
    // API retries it on Anthropic's recommended fallback model in the same call.
    fallbacks: 'default',
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema,
    })),
    messages: toAnthropicMessages(messages),
  };

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${detail.slice(0, 500)}`);
  }

  const data = await res.json();

  if (data.stop_reason === 'refusal') {
    return { text: '', toolCalls: [], stopReason: 'refusal' };
  }

  const text = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
  const toolCalls = (data.content || [])
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, name: b.name, input: b.input }));

  return { text, toolCalls, stopReason: data.stop_reason };
}
