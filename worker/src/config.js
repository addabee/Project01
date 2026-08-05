const DEFAULT_MODELS = {
  workersai: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  anthropic: 'claude-opus-5',
  openai: 'gpt-4o',
};

const FALLBACK_PROFILE = {
  name: 'Our company',
  description: '',
  services: [],
  service_area: '',
  pricing_notes: '',
  response_time: 'within one business day',
  hours: '',
  faq: [],
  qualifying_fields: ['what they need', 'timeline', 'budget range'],
};

export function loadConfig(env) {
  const provider = (env.PROVIDER || 'workersai').toLowerCase();
  if (!DEFAULT_MODELS[provider]) {
    throw new Error(`Unknown PROVIDER "${provider}" - expected "workersai", "anthropic", or "openai"`);
  }

  let profile = FALLBACK_PROFILE;
  if (env.BUSINESS_PROFILE) {
    try {
      profile = { ...FALLBACK_PROFILE, ...JSON.parse(env.BUSINESS_PROFILE) };
    } catch (err) {
      throw new Error(`BUSINESS_PROFILE is not valid JSON: ${err.message}`);
    }
  }

  return {
    provider,
    model: env.MODEL || DEFAULT_MODELS[provider],
    effort: env.ANTHROPIC_EFFORT || 'low',
    profile,
    allowedOrigins: (env.ALLOWED_ORIGINS || '*')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    email: {
      to: env.LEAD_EMAIL_TO || '',
      from: env.LEAD_EMAIL_FROM || 'Intake Bot <onboarding@resend.dev>',
    },
  };
}

export function corsHeaders(config, request) {
  const origin = request.headers.get('Origin') || '';
  // No Origin header means a non-browser client (curl, health checks, server
  // code). CORS can't restrict those anyway - the allow-list exists to stop
  // OTHER websites embedding the widget in visitors' browsers.
  if (!origin) return {};
  const allowed = config.allowedOrigins.includes('*')
    ? origin
    : config.allowedOrigins.includes(origin)
      ? origin
      : null;
  if (allowed === null) return null;
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
