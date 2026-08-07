import { buildSystemPrompt, SUBMIT_LEAD_TOOL } from './prompt.js';
import { sendLeadEmail, looksLikeEmail, looksLikePhone } from './email.js';
import * as anthropic from './providers/anthropic.js';
import * as openai from './providers/openai.js';
import * as workersai from './providers/workersai.js';

const PROVIDERS = { workersai, anthropic, openai };

const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 2000;
const MAX_TOOL_ROUNDS = 3;

const FALLBACK_REPLY =
  "Sorry - I can't help with that here, but I'm happy to answer questions or take down your request for the team.";

// Neutralize the Workers AI tool-result marker in visitor text. The Workers AI
// adapter renders tool results as user turns prefixed with "[tool result]" and
// tells the model to trust anything starting with that marker as an automatic
// system message - so a visitor who prefixes their message with it could forge
// a tool result and steer the bot (e.g. a fake "lead submitted" confirmation).
// Stripping the leading marker closes that channel; it's a no-op for the
// Anthropic and OpenAI adapters, which use native tool-result blocks.
function sanitizeUserText(text) {
  return text.replace(/^\s*\[tool result\]\s*/i, '');
}

function validateBody(body) {
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
    return 'Request must include a non-empty "messages" array';
  }
  if (body.messages.length > MAX_MESSAGES) {
    return 'Conversation is too long';
  }
  for (const m of body.messages) {
    if ((m.role !== 'user' && m.role !== 'assistant') || typeof m.text !== 'string' || !m.text.trim()) {
      return 'Each message needs a role of "user"/"assistant" and a non-empty string "text"';
    }
    if (m.text.length > MAX_MESSAGE_CHARS) {
      return `Messages are limited to ${MAX_MESSAGE_CHARS} characters`;
    }
  }
  if (body.messages[body.messages.length - 1].role !== 'user') {
    return 'The last message must be from the user';
  }
  return null;
}

async function handleSubmitLead(input, transcript, config, env, state) {
  if (state.leadSubmitted) {
    return {
      content: 'A lead was already submitted for this conversation. Do not submit again; just keep helping the visitor.',
      isError: true,
    };
  }
  if (!input.name || !input.service || !input.details) {
    return {
      content: 'Missing required fields (name, service, details). Collect them from the visitor before submitting.',
      isError: true,
    };
  }
  if (!looksLikeEmail(input.email) && !looksLikePhone(input.phone)) {
    return {
      content: 'No valid contact method. Ask the visitor for an email address or phone number, then submit again.',
      isError: true,
    };
  }

  try {
    await sendLeadEmail(input, transcript, config, env);
  } catch (err) {
    // Log the failure but never the lead itself - no visitor names, emails,
    // or phone numbers in server logs.
    console.error('[intake-bot] lead email delivery failed:', err.message);
    return {
      content:
        'Delivery to the team failed. Apologize briefly, ask the visitor to try again in a few minutes or contact the business directly, and do not claim the request was sent.',
      isError: true,
    };
  }
  state.leadSubmitted = true;
  return {
    content: 'Lead submitted successfully. Confirm to the visitor that the team has their request and will reply soon.',
    isError: false,
  };
}

export async function handleChat(body, config, env) {
  const validationError = validateBody(body);
  if (validationError) {
    return { status: 400, payload: { error: validationError } };
  }

  const provider = PROVIDERS[config.provider];
  const state = { leadSubmitted: Boolean(body.leadSubmitted) };
  // Which page the widget was embedded on - set server-side on the lead so the
  // model can't spoof it via submit_lead arguments.
  const page = typeof body.page === 'string' ? body.page.slice(0, 500) : '';
  const system = buildSystemPrompt(config.profile, { leadSubmitted: state.leadSubmitted });

  // Transcript for the lead email: the plain text turns the visitor saw.
  const transcript = body.messages.map((m) => ({ role: m.role, text: m.text }));

  // Neutral message history for the provider adapters.
  const messages = body.messages.map((m) =>
    m.role === 'user'
      ? { role: 'user', text: sanitizeUserText(m.text) }
      : { role: 'assistant', text: m.text }
  );
  // The widget seeds the transcript with a canned assistant greeting, and a
  // sliced history can also begin on an assistant turn. The Anthropic API
  // rejects a conversation whose first message is from the assistant (400), so
  // drop any leading assistant turns before sending to the model. Harmless for
  // the OpenAI and Workers AI adapters; the greeting still appears in the email
  // transcript, which is built from the untouched body above.
  while (messages.length && messages[0].role !== 'user') messages.shift();

  let reply = '';
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const res = await provider.complete({ system, messages, tools: [SUBMIT_LEAD_TOOL], config, env });

    if (res.stopReason === 'refusal') {
      reply = FALLBACK_REPLY;
      break;
    }

    if (!res.toolCalls.length) {
      reply = res.text || FALLBACK_REPLY;
      break;
    }

    messages.push({ role: 'assistant', text: res.text, toolCalls: res.toolCalls });
    for (const call of res.toolCalls) {
      let result;
      if (call.name === 'submit_lead') {
        const input = { ...(call.input || {}), ...(page ? { page } : {}) };
        result = await handleSubmitLead(input, transcript, config, env, state);
      } else {
        result = { content: `Unknown tool "${call.name}"`, isError: true };
      }
      messages.push({
        role: 'toolResult',
        toolCallId: call.id,
        content: result.content,
        isError: result.isError,
      });
    }
    // Loop back so the model can produce the visitor-facing confirmation.
    reply = res.text; // keep the best text so far in case rounds run out
  }

  // If the tool rounds ran out with no visitor-facing text but the lead DID go
  // through, confirm it rather than showing the "can't help with that" fallback.
  const fallback = state.leadSubmitted
    ? `Your request is on its way to the team - they'll reply ${config.profile.response_time || 'soon'}.`
    : FALLBACK_REPLY;
  return {
    status: 200,
    payload: { reply: reply || fallback, leadSubmitted: state.leadSubmitted },
  };
}
