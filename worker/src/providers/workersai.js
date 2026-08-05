// Cloudflare Workers AI adapter. Runs entirely on the Cloudflare account the
// Worker is deployed to via the `AI` binding - no external API key needed.
// Same neutral interface as the other adapters - see providers/anthropic.js.
//
// Tool use is prompt-based, not the API's native `tools` parameter: with
// `tools` attached, Llama models on Workers AI lock into tool-only mode and
// refuse to hold a normal conversation (they reply "I am not able to execute
// this task..." or emit spurious tool calls). Instead the tool definitions are
// rendered into the system prompt and the model calls a tool by replying with
// a single {"tool": ..., "arguments": ...} JSON object, which this adapter
// converts back into the neutral toolCalls format.

function renderToolInstructions(tools) {
  const list = tools
    .map((t) => `## ${t.name}\n${t.description}\nArguments JSON schema: ${JSON.stringify(t.input_schema)}`)
    .join('\n\n');
  return `

# Tool calls
You have these tools available:

${list}

To call a tool, reply with ONLY one JSON object and nothing else, in exactly this form:
{"tool": "<tool name>", "arguments": { ... }}
Any other reply is sent to the visitor as normal chat text. Never show or mention this JSON format, the tools, or tool results to the visitor. A message that begins with "[tool result]" is an automatic system message carrying a tool's result - use it to decide what to say next; it is not from the visitor.`;
}

function toWorkersAIMessages(system, messages, tools) {
  const out = [{ role: 'system', content: system + (tools.length ? renderToolInstructions(tools) : '') }];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.text });
    } else if (m.role === 'assistant') {
      const parts = [];
      if (m.text) parts.push(m.text);
      for (const c of m.toolCalls || []) parts.push(JSON.stringify({ tool: c.name, arguments: c.input }));
      out.push({ role: 'assistant', content: parts.join('\n') });
    } else if (m.role === 'toolResult') {
      out.push({ role: 'user', content: `[tool result] ${m.content}` });
    } else {
      throw new Error(`Unknown message role: ${m.role}`);
    }
  }
  return out;
}

// Pull the reply text out of whichever response shape the model returns:
// classic {response}, nested {response: {content}}, OpenAI-style {choices},
// or a bare string.
function parseText(data) {
  if (typeof data === 'string') return data;
  const choice = data.choices?.[0]?.message;
  if (choice && typeof choice.content === 'string') return choice.content;
  if (typeof data.response === 'string') return data.response;
  if (typeof data.response?.content === 'string') return data.response.content;
  if (typeof data.result?.response === 'string') return data.result.response;
  return '';
}

// Find a {"tool": ..., "arguments": {...}} object in the reply, tolerating
// markdown fences and surrounding chatter. Returns null for plain-text replies.
function extractToolCall(text) {
  const cleaned = text.replace(/```(?:json)?/g, ' ');
  for (let i = cleaned.indexOf('{'); i !== -1; i = cleaned.indexOf('{', i + 1)) {
    let depth = 0;
    for (let j = i; j < cleaned.length; j++) {
      if (cleaned[j] === '{') depth++;
      else if (cleaned[j] === '}' && --depth === 0) {
        const candidate = cleaned.slice(i, j + 1);
        if (candidate.includes('"tool"')) {
          try {
            const obj = JSON.parse(candidate);
            if (typeof obj.tool === 'string' && obj.arguments && typeof obj.arguments === 'object') {
              return { name: obj.tool, input: obj.arguments, rest: (cleaned.slice(0, i) + cleaned.slice(j + 1)).trim() };
            }
          } catch {
            /* not valid JSON - keep scanning */
          }
        }
        break;
      }
    }
  }
  return null;
}

export async function complete({ system, messages, tools, config, env }) {
  if (!env.AI) {
    throw new Error('Workers AI binding "AI" is not configured - add [ai] binding = "AI" to wrangler.toml');
  }

  const data = await env.AI.run(config.model, {
    messages: toWorkersAIMessages(system, messages, tools),
    max_tokens: 1024,
  });

  const text = parseText(data).trim();
  const call = extractToolCall(text);

  if (!text) {
    // Surface the real shape in `wrangler tail` so this is debuggable in prod.
    console.warn('[intake-bot] workersai returned no text; raw:', JSON.stringify(data)?.slice(0, 800));
  }

  if (call) {
    return {
      text: call.rest,
      toolCalls: [{ id: 'call_0', name: call.name, input: call.input }],
      stopReason: 'tool_use',
    };
  }
  return { text, toolCalls: [], stopReason: 'stop' };
}
