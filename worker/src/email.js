// Lead summary email, sent via Resend (https://resend.com). If RESEND_API_KEY
// is not configured, the lead is logged so nothing is silently lost in dev.

const RESEND_URL = 'https://api.resend.com/emails';

export function looksLikeEmail(s) {
  return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}

export function looksLikePhone(s) {
  return typeof s === 'string' && (s.match(/\d/g) || []).length >= 7;
}

const FIELD_LABELS = [
  ['name', 'Name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['company', 'Company'],
  ['service', 'Service'],
  ['details', 'Details'],
  ['location', 'Location'],
  ['timeline', 'Timeline'],
  ['budget', 'Budget'],
  ['rating', 'Rating'],
  ['rating_reason', 'Why this rating'],
  ['followup', 'Suggested follow-up'],
  ['page', 'Submitted from'],
];

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function formatLeadEmail(lead, transcript, profile) {
  // Header values must be single-line; lead fields are model output.
  const subject = `New lead: ${lead.name} - ${lead.service} [${lead.rating}]`.replace(/[\r\n]+/g, ' ');

  const rows = FIELD_LABELS.filter(([key]) => lead[key]).map(
    ([key, label]) =>
      `<tr><td style="padding:6px 12px 6px 0;color:#666;vertical-align:top;white-space:nowrap">${label}</td>` +
      `<td style="padding:6px 0">${escapeHtml(lead[key])}</td></tr>`
  );

  const transcriptHtml = transcript
    .map(
      (m) =>
        `<p style="margin:6px 0"><strong>${m.role === 'user' ? 'Visitor' : 'Bot'}:</strong> ${escapeHtml(m.text)}</p>`
    )
    .join('\n');

  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;color:#1a1a1a">
  <h2 style="margin:0 0 4px">New lead from the ${escapeHtml(profile.name)} website chat</h2>
  <p style="margin:0 0 16px;color:#666">Rated <strong>${escapeHtml(lead.rating)}</strong> by the intake bot.</p>
  <table style="border-collapse:collapse;font-size:14px">${rows.join('\n')}</table>
  <h3 style="margin:24px 0 8px">Conversation transcript</h3>
  <div style="font-size:13px;color:#333;border-left:3px solid #ddd;padding-left:12px">${transcriptHtml}</div>
</div>`;

  const text = [
    `New lead from the ${profile.name} website chat`,
    '',
    ...FIELD_LABELS.filter(([key]) => lead[key]).map(([key, label]) => `${label}: ${lead[key]}`),
    '',
    'Transcript:',
    ...transcript.map((m) => `${m.role === 'user' ? 'Visitor' : 'Bot'}: ${m.text}`),
  ].join('\n');

  return { subject, html, text };
}

export async function sendLeadEmail(lead, transcript, config, env) {
  const { subject, html, text } = formatLeadEmail(lead, transcript, config.profile);

  if (!env.RESEND_API_KEY) {
    // Dev fallback (documented): no key means this deploy can't email at all,
    // so log the lead in full to `wrangler tail` instead of losing it.
    console.log('[intake-bot] email not configured; lead follows:', JSON.stringify(lead));
    return { delivered: false };
  }
  if (!config.email.to) {
    // A key with no recipient is a production misconfiguration, not dev mode -
    // fail without putting the visitor's details in server logs.
    throw new Error('LEAD_EMAIL_TO is not configured');
  }

  const payload = {
    from: config.email.from,
    to: config.email.to.split(',').map((s) => s.trim()),
    subject,
    html,
    text,
  };
  // Only a well-formed address may become Reply-To: Resend rejects the whole
  // send over a bad one, which would lose a lead that has a valid phone.
  if (looksLikeEmail(lead.email)) payload.reply_to = lead.email.trim();

  const res = await fetch(RESEND_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Resend API error ${res.status}: ${detail.slice(0, 300)}`);
  }
  return { delivered: true };
}
