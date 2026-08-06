# AI Intake & Quote Bot

An embeddable chat widget that qualifies leads, collects the details needed for a
quote, and emails your team a structured summary — backed by a single,
provider-swappable Cloudflare Worker.

```
Visitor's browser                         Cloudflare Worker
┌──────────────────────┐   POST /api/chat  ┌─────────────────────────────┐
│ <script> widget      │ ────────────────► │ prompt + qualification loop │──► Anthropic / OpenAI
│ (one file, no deps)  │ ◄──────────────── │ submit_lead tool handler    │──► Resend (lead email)
└──────────────────────┘      {reply}      └─────────────────────────────┘
```

- **One deploy serves everything**: the API, the embeddable `intake-widget.js`,
  and a demo page are all served by the same Worker.
- **No API key required by default**: the default provider is
  [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/)
  (Llama 3.3 70B), which runs on the same Cloudflare account you deploy to —
  free daily allowance, then pay-as-you-go on your Cloudflare bill.
- **Provider-swappable**: `PROVIDER=workersai` (default), `anthropic`
  (`claude-opus-5`), or `openai` (`gpt-4o`) — one env var, identical behavior.
- **Structured leads**: the model calls a `submit_lead` tool with name, contact
  info, project details, timeline, budget, and a hot/warm/cold rating with
  reasoning. The Worker validates contact info, emails a formatted summary via
  [Resend](https://resend.com) (with the full transcript and `Reply-To` set to
  the lead), and confirms to the visitor.
- **Rebrandable via config**: everything the bot knows about the business lives
  in the `BUSINESS_PROFILE` JSON var — services, service area, pricing notes,
  FAQ, and which qualifying questions to ask. No code changes to reuse it for a
  different client. The shipped profile is Example Studio (photography & video).
- **Ballpark quotes**: each service can carry a `typical_range`
  (`{"name": ..., "typical_range": "$200-$450 per hour", "notes": ...}`), and
  the bot shares it as a market-rate ballpark when visitors ask about price —
  while making clear the exact quote comes from the team. Services without a
  range are quoted by the team only; the bot never invents numbers.

## Quick start — no API keys needed

```sh
cd worker
npx wrangler deploy      # logs you in to Cloudflare on first run
```

Open `https://intake-quote-bot.YOUR-SUBDOMAIN.workers.dev/demo.html` and click
the chat bubble. That's the whole setup: the default provider is Workers AI,
which authenticates through the deployment itself. Without a `RESEND_API_KEY`,
submitted leads are logged (visible via `npx wrangler tail`) instead of
emailed, so the full flow works with zero secrets.

For local iteration, `npx wrangler dev` serves the same thing at
http://localhost:8787/demo.html (it still requires being logged in to
Cloudflare, since Workers AI models run remotely).

## Production checklist

```sh
cd worker
npx wrangler secret put RESEND_API_KEY      # so leads are emailed
npx wrangler secret put ANTHROPIC_API_KEY   # only if switching PROVIDER to anthropic
```

Then edit `wrangler.toml`:

- `BUSINESS_PROFILE` — the business the bot represents (see the shipped example)
- `LEAD_EMAIL_TO` / `LEAD_EMAIL_FROM` — where summaries go and the verified
  Resend sender they come from
- `ALLOWED_ORIGINS` — lock the API to your site's origin(s) in production

## Embed on any site

```html
<script src="https://YOUR-WORKER.workers.dev/intake-widget.js" async
        data-title="Summit Decks &amp; Patios"
        data-subtitle="Ask us anything or get a quote"
        data-greeting="Hi! Want a quick quote, or have a question?"
        data-accent="#1f6f43"></script>
```

The widget defaults its API endpoint to the origin the script was loaded from,
so the single tag above is the whole integration. Optional attributes:
`data-endpoint` (point at a different API origin), `data-position`
(`right`/`left`), `data-storage` (`session` default; `none` disables
persistence across page navigations).

## Swapping providers

```toml
# wrangler.toml
PROVIDER = "workersai"  # or "anthropic" / "openai"
MODEL = ""              # optional override; defaults:
                        #   workersai: @cf/meta/llama-3.3-70b-instruct-fp8-fast
                        #   anthropic: claude-opus-5
                        #   openai:    gpt-4o
```

Adapters live in `worker/src/providers/`. Each converts a small neutral message
format (user / assistant / tool-result turns plus a neutral tool schema) to its
native API, so adding another provider is one new ~80-line file. Workers AI
needs no key (it uses the Worker's `AI` binding); Anthropic and OpenAI need
their respective `*_API_KEY` secret. Anthropic gives the highest answer
quality; Workers AI is free-tier and keyless.

## Prompt design

The system prompt is rendered from `BUSINESS_PROFILE` in
`worker/src/prompt.js`. The important behaviors it encodes:

- **Chat-shaped replies** — 1–3 sentences, one question per turn, answer the
  visitor's question before asking the next one.
- **Grounded answers** — the bot may only claim what's in the business facts;
  anything else becomes "let me have the team follow up" + contact capture.
- **Qualification rubric** — hot / warm / cold definitions the model applies
  silently; the rating and its reasoning are part of the submitted lead, never
  the conversation tone.
- **Early, imperfect submission** — the bot submits once it has a name, one
  contact method, and a picture of the need, and also submits partial info when
  a visitor is leaving. Contact-info validity is enforced in code: a
  `submit_lead` call without a plausible email or phone gets an error tool
  result telling the model to go collect one.
- **Guardrails** — no invented prices or promises, off-topic requests deflected,
  prompt-extraction attempts declined, spam never submitted.

## API

`POST /api/chat`

```json
{
  "messages": [{ "role": "user", "text": "How much is a 300 sq ft deck?" }],
  "leadSubmitted": false,
  "page": "https://example.com/services"
}
```

`page` is optional — the widget sends the URL it's embedded on, and it appears
in the lead email as "Submitted from".

→ `{ "reply": "...", "leadSubmitted": false }`

The Worker is stateless: the widget stores the transcript in `sessionStorage`
and sends it with each request (capped at 40 messages / 2,000 chars each). The
tool-use loop (model → `submit_lead` → email → model confirmation) happens
entirely within one request. `GET /api/health` reports the active provider.

## Notes & limits

- **Abuse**: three built-in protections — input caps, `ALLOWED_ORIGINS`, and a
  per-IP [rate-limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
  on `/api/chat` (15 requests/minute, configurable in `wrangler.toml`; the
  widget shows a "wait a minute" notice on 429). The limit is enforced inside
  the Worker, so it also covers the `workers.dev` origin, which zone-level WAF
  rules cannot reach. For public high-traffic sites, consider adding
  [Turnstile](https://developers.cloudflare.com/turnstile/) on top.
- **Duplicate submissions**: the widget passes `leadSubmitted` back so the
  prompt and tool handler both prevent re-submitting the same conversation.
- **Anthropic specifics**: uses adaptive thinking with `effort: low` for
  chat-speed replies, prompt caching on the system prompt, and server-side
  refusal fallbacks (`fallbacks: "default"`), so a classifier false-positive
  degrades to another Claude model instead of an error.
