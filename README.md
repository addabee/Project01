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
- **Provider-swappable**: `PROVIDER=anthropic` (default, `claude-opus-5`) or
  `PROVIDER=openai` — one env var, identical behavior.
- **Structured leads**: the model calls a `submit_lead` tool with name, contact
  info, project details, timeline, budget, and a hot/warm/cold rating with
  reasoning. The Worker validates contact info, emails a formatted summary via
  [Resend](https://resend.com) (with the full transcript and `Reply-To` set to
  the lead), and confirms to the visitor.
- **Rebrandable via config**: everything the bot knows about the business lives
  in the `BUSINESS_PROFILE` JSON var — services, service area, pricing notes,
  FAQ, and which qualifying questions to ask. No code changes to reuse it for a
  different client.

## Quick start (local)

```sh
cd worker
cp .dev.vars.example .dev.vars   # add your ANTHROPIC_API_KEY
npx wrangler dev
```

Open http://localhost:8787/demo.html and click the chat bubble. Without a
`RESEND_API_KEY`, submitted leads are logged to the wrangler console instead of
emailed, so you can test the whole flow with just an Anthropic key.

## Deploy

```sh
cd worker
npx wrangler deploy
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put RESEND_API_KEY      # optional but recommended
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
PROVIDER = "openai"     # or "anthropic"
MODEL = ""              # optional override; defaults: claude-opus-5 / gpt-4o
```

Adapters live in `worker/src/providers/`. Both convert a small neutral message
format (user / assistant / tool-result turns plus a neutral tool schema) to
their native APIs, so adding another provider is one new ~80-line file.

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
  "leadSubmitted": false
}
```

→ `{ "reply": "...", "leadSubmitted": false }`

The Worker is stateless: the widget stores the transcript in `sessionStorage`
and sends it with each request (capped at 40 messages / 2,000 chars each). The
tool-use loop (model → `submit_lead` → email → model confirmation) happens
entirely within one request. `GET /api/health` reports the active provider.

## Notes & limits

- **Abuse**: input caps plus `ALLOWED_ORIGINS` are the built-in protections. For
  public high-traffic sites, add a
  [Cloudflare WAF rate-limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/)
  on `/api/chat` and/or Turnstile.
- **Duplicate submissions**: the widget passes `leadSubmitted` back so the
  prompt and tool handler both prevent re-submitting the same conversation.
- **Anthropic specifics**: uses adaptive thinking with `effort: low` for
  chat-speed replies, prompt caching on the system prompt, and server-side
  refusal fallbacks (`fallbacks: "default"`), so a classifier false-positive
  degrades to another Claude model instead of an error.
