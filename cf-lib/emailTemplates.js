// Brevo transactional email sender & all branded email HTML templates for Cloudflare Workers.

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

export async function sendViaBrevo({
  to,
  subject,
  htmlContent,
  textContent,
  sender,
  replyTo,
  tags = [],
}, env = {}) {
  const apiKey = env.BREVO_API_KEY;
  if (!apiKey) throw new Error('[emailService] BREVO_API_KEY not set');

  const resolvedSender = sender || {
    name:  env.BREVO_SENDER_NAME  || 'App',
    email: env.BREVO_SENDER_EMAIL || '',
  };

  const payload = {
    sender: resolvedSender,
    to: Array.isArray(to) ? to : [{ email: to }],
    subject,
    htmlContent,
    textContent,
    tags: ['tingletap-transactional', ...tags],
  };
  if (replyTo) payload.replyTo = replyTo;

  const res = await fetch(BREVO_ENDPOINT, {
    method: 'POST',
    headers: { 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const error = new Error(`Brevo ${res.status}: ${err.message || JSON.stringify(err)}`);
    error.httpStatus = res.status;
    error.brevoData = err;
    throw error;
  }

  return res.json();
}

export function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

export const EMAIL_THEMES = {
  purple: {
    gradient: 'linear-gradient(135deg,#7c3aed 0%,#a855f7 55%,#6366f1 100%)',
    bar:      'linear-gradient(90deg,#6d28d9,#9333ea,#c084fc,#e879f9,#c084fc,#9333ea,#6d28d9)',
    accent:   '#7c3aed', accent2: '#a855f7', tag: 'Official Communication', replyTag: 'Official Reply',
    border:   'rgba(124,58,237,.18)', roleColor: '#7c3aed',
  },
  blue: {
    gradient: 'linear-gradient(135deg,#1d4ed8 0%,#3b82f6 55%,#0ea5e9 100%)',
    bar:      'linear-gradient(90deg,#1e40af,#2563eb,#60a5fa,#38bdf8,#60a5fa,#2563eb,#1e40af)',
    accent:   '#1d4ed8', accent2: '#3b82f6', tag: 'Technical Support', replyTag: 'Technical Support Reply',
    border:   'rgba(59,130,246,.18)', roleColor: '#1d4ed8',
  },
  amber: {
    gradient: 'linear-gradient(135deg,#b45309 0%,#d97706 55%,#f59e0b 100%)',
    bar:      'linear-gradient(90deg,#92400e,#b45309,#fbbf24,#fcd34d,#fbbf24,#b45309,#92400e)',
    accent:   '#b45309', accent2: '#d97706', tag: 'Account Support', replyTag: 'Account Support Reply',
    border:   'rgba(217,119,6,.18)', roleColor: '#b45309',
  },
  red: {
    gradient: 'linear-gradient(135deg,#dc2626 0%,#f43f5e 55%,#e11d48 100%)',
    bar:      'linear-gradient(90deg,#b91c1c,#dc2626,#f87171,#fb7185,#f87171,#dc2626,#b91c1c)',
    accent:   '#dc2626', accent2: '#f43f5e', tag: 'Alert &amp; Report', replyTag: 'Alert &amp; Report Reply',
    border:   'rgba(220,38,38,.18)', roleColor: '#dc2626',
  },
  gold: {
    gradient: 'linear-gradient(135deg,#78350f 0%,#b45309 35%,#d97706 65%,#f59e0b 100%)',
    bar:      'linear-gradient(90deg,#78350f,#b45309,#f59e0b,#fde68a,#f59e0b,#b45309,#78350f)',
    accent:   '#92400e', accent2: '#d97706', tag: 'Badge &amp; Verification', replyTag: 'Badge &amp; Verification Reply',
    border:   'rgba(217,119,6,.2)', roleColor: '#92400e',
  },
  green: {
    gradient: 'linear-gradient(135deg,#065f46 0%,#059669 55%,#10b981 100%)',
    bar:      'linear-gradient(90deg,#064e3b,#059669,#34d399,#6ee7b7,#34d399,#059669,#064e3b)',
    accent:   '#065f46', accent2: '#059669', tag: 'Premium Support', replyTag: 'Premium Support Reply',
    border:   'rgba(5,150,105,.18)', roleColor: '#065f46',
  },
  teal: {
    gradient: 'linear-gradient(135deg,#0f766e 0%,#0d9488 55%,#14b8a6 100%)',
    bar:      'linear-gradient(90deg,#134e4a,#0d9488,#2dd4bf,#5eead4,#2dd4bf,#0d9488,#134e4a)',
    accent:   '#0f766e', accent2: '#0d9488', tag: 'Feature &amp; Suggestions', replyTag: 'Feature &amp; Suggestion Reply',
    border:   'rgba(13,148,136,.18)', roleColor: '#0f766e',
  },
  pink: {
    gradient: 'linear-gradient(135deg,#9d174d 0%,#db2777 55%,#ec4899 100%)',
    bar:      'linear-gradient(90deg,#831843,#db2777,#f472b6,#fbcfe8,#f472b6,#db2777,#831843)',
    accent:   '#9d174d', accent2: '#db2777', tag: 'Welcome', replyTag: 'Welcome Reply',
    border:   'rgba(219,39,119,.18)', roleColor: '#9d174d',
  },
  indigo: {
    gradient: 'linear-gradient(135deg,#3730a3 0%,#4f46e5 55%,#6366f1 100%)',
    bar:      'linear-gradient(90deg,#312e81,#4338ca,#818cf8,#a5b4fc,#818cf8,#4338ca,#312e81)',
    accent:   '#3730a3', accent2: '#4f46e5', tag: 'General Inquiry', replyTag: 'General Reply',
    border:   'rgba(79,70,229,.18)', roleColor: '#3730a3',
  },
};

export function getThemeKeyBySubject(subject) {
  const s = (subject || '').toLowerCase();
  if (s.includes('technical') || s.includes('support'))        return 'blue';
  if (s.includes('account') || s.includes('id issue'))         return 'amber';
  if (s.includes('report') || s.includes('bug'))               return 'red';
  if (s.includes('badge') || s.includes('verification'))       return 'gold';
  if (s.includes('premium') || s.includes('billing'))          return 'green';
  if (s.includes('feature') || s.includes('suggestion') || s.includes('request')) return 'teal';
  if (s.includes('welcome') || s.includes('greeting'))         return 'pink';
  return 'indigo';
}

const HEART_SM = `<span style="color:#f43f5e;font-size:18px;line-height:1;display:inline-block;vertical-align:middle;">&#10084;</span>`;
const HEART_LG = `<span style="color:#f43f5e;font-size:20px;line-height:1;display:inline-block;vertical-align:middle;">&#10084;</span>`;

export function buildContactHtml({ appName, name, email, subject, message, route, date, theme }) {
  const t = theme || EMAIL_THEMES[getThemeKeyBySubject(subject)] || EMAIL_THEMES.indigo;
  const tag = route === 'administration' ? 'Administration' : 'Support Team';
  const escapedMsg = String(message || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>');

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f0ff;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(155deg,#f2effe 0%,#ede9f9 55%,#e8e2f6 100%);min-height:100vh;">
<tr><td align="center" style="padding:28px 12px;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:580px;width:100%;background:#fff;border-radius:22px;border:1px solid ${t.border};box-shadow:0 16px 56px rgba(109,40,217,.1);overflow:hidden;">
  <tr><td style="height:4px;padding:0;line-height:0;font-size:0;background:${t.bar};">&nbsp;</td></tr>
  <tr><td style="background:${t.gradient};padding:28px 36px 24px;">
    <p style="margin:0 0 6px;color:rgba(255,255,255,.8);font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;">${escHtml(appName)}&trade; &middot; Contact Form &middot; ${escHtml(tag)}</p>
    <p style="margin:0 0 4px;color:#fff;font-size:20px;font-weight:800;">${escHtml(subject)}</p>
    <p style="margin:0;color:rgba(255,255,255,.75);font-size:12px;">${escHtml(date)}</p>
  </td></tr>
  <tr><td style="padding:28px 36px 24px;">
    <table style="width:100%;border-collapse:collapse;margin-bottom:20px;">
      <tr><td style="padding:7px 12px;background:#f5f3ff;border-radius:8px 8px 0 0;color:#6b7280;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;">From</td></tr>
      <tr><td style="padding:10px 12px;border:1px solid #f3f4f6;border-top:none;border-radius:0 0 8px 8px;">
        <span style="font-weight:700;color:#1e1b4b;font-size:15px;">${escHtml(name)}</span>
        <span style="color:#9ca3af;font-size:13px;margin-left:8px;">&lt;${escHtml(email)}&gt;</span>
      </td></tr>
    </table>
    <p style="margin:0 0 14px;"><span style="display:inline-block;background:${t.gradient};color:#fff;font-size:11px;font-weight:700;letter-spacing:.06em;padding:4px 12px;border-radius:20px;">${t.tag}</span></p>
    <div style="background:#fafafa;border-left:3px solid ${t.accent2};border-radius:0 10px 10px 0;padding:16px 20px;color:#374151;font-size:14px;line-height:1.85;margin-bottom:18px;">${escapedMsg}</div>
    <div style="padding:14px 16px;background:#fdf4ff;border-radius:10px;border:1px solid #e9d5ff;margin-bottom:6px;">
      <p style="margin:0;color:${t.accent};font-size:12px;font-weight:600;">Reply directly to <a href="mailto:${escHtml(email)}" style="color:${t.accent2};">${escHtml(email)}</a></p>
    </div>
  </td></tr>
  <tr><td style="padding:0 28px;"><div style="height:1px;background:linear-gradient(90deg,transparent,${t.border},transparent);"></div></td></tr>
  <tr><td align="center" style="padding:16px 28px 10px;background:#faf8ff;">
    <p style="margin:0 0 10px;">${HEART_LG}&nbsp;<span style="font-size:12px;font-weight:800;color:${t.accent};letter-spacing:.3px;">Developed by Adrashtra</span>&nbsp;<span style="font-size:12px;color:#d8b4fe;">&middot;</span>&nbsp;<span style="font-size:12px;font-weight:800;color:#db2777;">Loved by India</span>&nbsp;${HEART_LG}</p>
    <p style="margin:0 0 4px;font-size:10.5px;color:#c4b5fd;">&copy; 2026 <strong style="color:#9333ea;">${escHtml(appName)}&trade;</strong> &middot; India's Premium Chat Community &middot; All rights reserved.</p>
  </td></tr>
  <tr><td style="height:4px;padding:0;line-height:0;font-size:0;background:${t.bar};">&nbsp;</td></tr>
</table></td></tr></table></body></html>`;
}

export function buildReplyHtml({ appName, subject, replyBody, originalFrom, originalDate, originalBody, senderName, senderEmail, themeKey }) {
  const t = EMAIL_THEMES[themeKey] || EMAIL_THEMES.purple;
  const escapedReply    = String(replyBody    || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>');
  const escapedOriginal = String(originalBody || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>');

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f0ff;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(155deg,#f2effe 0%,#ede9f9 55%,#e8e2f6 100%);min-height:100vh;">
<tr><td align="center" style="padding:28px 12px;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;width:100%;background:#fff;border-radius:18px;border:1px solid ${t.border};box-shadow:0 6px 48px rgba(124,58,237,.1);overflow:hidden;">
  <tr><td style="height:4px;padding:0;line-height:0;font-size:0;background:${t.bar};">&nbsp;</td></tr>
  <tr><td style="background:${t.gradient};padding:32px 36px 26px;">
    <p style="margin:0 0 6px;color:rgba(255,255,255,.8);font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;">${escHtml(appName)}&trade; &middot; ${t.replyTag}</p>
    <p style="margin:0;color:#fff;font-size:20px;font-weight:800;">${escHtml(subject)}</p>
  </td></tr>
  <tr><td style="padding:32px 36px 28px;">
    <p style="margin:0 0 16px;"><span style="display:inline-block;background:${t.gradient};color:#fff;font-size:11px;font-weight:700;letter-spacing:.06em;padding:4px 12px;border-radius:20px;">${t.replyTag}</span></p>
    <div style="background:#fafafa;border-left:3px solid ${t.accent2};border-radius:0 10px 10px 0;padding:16px 20px;margin-bottom:24px;color:#374151;font-size:15px;line-height:1.85;">${escapedReply}</div>
    <div style="border-top:1px solid #f3f4f6;padding-top:18px;">
      <p style="margin:0 0 3px;color:#9ca3af;font-size:12px;">Regards,</p>
      <p style="margin:0 0 2px;color:#1e1b4b;font-size:15px;font-weight:700;">${escHtml(senderName)}</p>
      <p style="margin:0 0 2px;color:${t.roleColor};font-size:12px;font-weight:600;">Owner &middot; Godfather &middot; ${escHtml(appName)}&trade;</p>
      <a href="mailto:${escHtml(senderEmail)}" style="color:${t.accent2};font-size:12px;text-decoration:none;">${escHtml(senderEmail)}</a>
    </div>
    ${originalBody ? `<div style="margin-top:22px;padding:14px 16px;background:#f9fafb;border-radius:8px;border:1px solid #f3f4f6;">
      <p style="margin:0 0 6px;color:#9ca3af;font-size:11px;">On ${escHtml(originalDate)}, ${escHtml(originalFrom)} wrote:</p>
      <div style="color:#6b7280;font-size:13px;line-height:1.7;">${escapedOriginal}</div>
    </div>` : ''}
  </td></tr>
  <tr><td align="center" style="background:#faf8ff;border-top:1px solid #f3f4f6;padding:14px 36px;">
    <p style="margin:0 0 6px;">${HEART_SM}&nbsp;<span style="font-size:12px;font-weight:800;color:${t.accent};letter-spacing:.3px;">Developed by Adrashtra</span>&nbsp;<span style="font-size:12px;color:#d8b4fe;">&middot;</span>&nbsp;<span style="font-size:12px;font-weight:800;color:#db2777;">Loved by India</span>&nbsp;${HEART_SM}</p>
    <p style="margin:0;color:#9ca3af;font-size:11px;">&copy; 2026 ${escHtml(appName)}&trade; &middot; India's Premium Chat Community</p>
  </td></tr>
  <tr><td style="height:4px;padding:0;line-height:0;font-size:0;background:${t.bar};">&nbsp;</td></tr>
</table></td></tr></table></body></html>`;
}

export function buildCustomEmailHtml({ appName, subject, message, senderName, senderEmail, recipientName, date, theme }) {
  const t = EMAIL_THEMES[theme] || EMAIL_THEMES.purple;
  const escapedMsg = String(message || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
  const tag = theme === 'indigo' ? 'General Communication' : t.tag;

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f0ff;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(155deg,#f2effe 0%,#ede9f9 55%,#e8e2f6 100%);min-height:100vh;">
<tr><td align="center" style="padding:28px 12px;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;width:100%;background:#fff;border-radius:18px;border:1px solid ${t.border};box-shadow:0 6px 48px rgba(124,58,237,.1);overflow:hidden;">
  <tr><td style="height:4px;padding:0;line-height:0;font-size:0;background:${t.bar};">&nbsp;</td></tr>
  <tr><td style="background:${t.gradient};padding:36px 40px 30px;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td>
        <p style="margin:0 0 6px;color:rgba(255,255,255,.8);font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;">${escHtml(appName)}&trade; &middot; ${tag}</p>
        <p style="margin:0;color:#fff;font-size:21px;font-weight:800;line-height:1.3;">${escHtml(subject)}</p>
      </td>
      <td align="right" style="padding-left:16px;white-space:nowrap;vertical-align:top;">
        <div style="background:rgba(255,255,255,.12);border-radius:8px;padding:6px 12px;display:inline-block;">
          <span style="color:rgba(255,255,255,.85);font-size:11px;font-weight:600;">${escHtml(date)}</span>
        </div>
      </td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:36px 40px 32px;">
    <p style="margin:0 0 16px;"><span style="display:inline-block;background:${t.gradient};color:#fff;font-size:11px;font-weight:700;letter-spacing:.06em;padding:4px 12px;border-radius:20px;">${tag}</span></p>
    <p style="margin:0 0 18px;color:#374151;font-size:15px;line-height:1.7;">Dear <strong style="color:#1e1b4b;">${escHtml(recipientName || `${appName} Member`)}</strong>,</p>
    <div style="background:#fafafa;border-left:3px solid ${t.accent2};border-radius:0 10px 10px 0;padding:18px 22px;margin-bottom:28px;color:#374151;font-size:15px;line-height:1.85;">${escapedMsg}</div>
    <div style="border-top:1px solid #f3f4f6;padding-top:22px;">
      <p style="margin:0 0 3px;color:#9ca3af;font-size:12px;">Regards,</p>
      <p style="margin:0 0 2px;color:#1e1b4b;font-size:15px;font-weight:700;">${escHtml(senderName)}</p>
      <p style="margin:0 0 2px;color:${t.roleColor};font-size:12px;font-weight:600;letter-spacing:.02em;">Owner &middot; Godfather &middot; ${escHtml(appName)}&trade;</p>
      <a href="mailto:${escHtml(senderEmail)}" style="color:${t.accent2};font-size:12px;text-decoration:none;">${escHtml(senderEmail)}</a>
    </div>
  </td></tr>
  <tr><td align="center" style="background:#faf8ff;border-top:1px solid #f3f4f6;padding:16px 40px;">
    <p style="margin:0 0 6px;">${HEART_SM}&nbsp;<span style="font-size:12px;font-weight:800;color:${t.accent};letter-spacing:.3px;">Developed by Adrashtra</span>&nbsp;<span style="font-size:12px;color:#d8b4fe;">&middot;</span>&nbsp;<span style="font-size:12px;font-weight:800;color:#db2777;">Loved by India</span>&nbsp;${HEART_SM}</p>
    <p style="margin:0;color:#9ca3af;font-size:11px;">&copy; 2026 ${escHtml(appName)}&trade; &middot; India's Premium Chat Community &middot; All rights reserved.</p>
  </td></tr>
  <tr><td style="height:4px;padding:0;line-height:0;font-size:0;background:${t.bar};">&nbsp;</td></tr>
</table></td></tr></table></body></html>`;
}

export function buildOTPHtml(appName, name, otp) {
  const n = String(name || 'there').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const o = String(otp);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${escHtml(appName)} – Your Verification Code</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap');
@media(max-width:600px){.outer{padding:16px 8px!important}.inner{padding:28px 18px 24px!important}.otp-num{font-size:30px!important;letter-spacing:6px!important}}
</style></head>
<body style="margin:0;padding:0;background:#ede9f9;font-family:'Inter',Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(155deg,#f3eeff 0%,#ede9f9 50%,#e8e4f6 100%);min-height:100vh;">
<tr><td class="outer" align="center" style="padding:32px 12px;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:24px;border:1px solid rgba(139,92,246,.16);box-shadow:0 20px 64px rgba(109,40,217,.13),0 4px 20px rgba(109,40,217,.07);overflow:hidden;">
  <tr><td style="height:5px;padding:0;line-height:0;font-size:0;background:linear-gradient(90deg,#6d28d9,#9333ea,#c084fc,#e879f9,#f472b6,#e879f9,#c084fc,#9333ea,#6d28d9);">&nbsp;</td></tr>
  <tr><td align="center" style="padding:36px 32px 22px;background:linear-gradient(180deg,#faf8ff 0%,#f5f0ff 50%,#fff 100%);">
    <div style="font-size:28px;font-weight:900;letter-spacing:.2px;margin:0 0 5px;color:#6d28d9;">${escHtml(appName)}</div>
    <div style="color:#a78bca;font-size:11px;letter-spacing:3.5px;text-transform:uppercase;font-weight:700;">Email Verification Code</div>
  </td></tr>
  <tr><td style="padding:0 32px;"><div style="height:1px;background:linear-gradient(90deg,transparent,rgba(139,92,246,.22),transparent);"></div></td></tr>
  <tr><td class="inner" style="padding:32px 36px 28px;">
    <h2 style="color:#1e0a3c;font-size:22px;font-weight:800;text-align:center;margin:0 0 10px;letter-spacing:-.3px;line-height:1.3;">Your Verification Code</h2>
    <p style="color:#5c4080;font-size:14px;text-align:center;margin:0 0 26px;line-height:1.65;">Hi <strong style="color:#6d28d9;">${n}</strong>, welcome to <strong style="color:#9333ea;">${escHtml(appName)}</strong>!<br>Use the code below to complete your sign-up.</p>
    <div style="background:linear-gradient(135deg,#f8f5ff,#f0ebff);border:1.5px solid rgba(109,40,217,.2);border-radius:20px;padding:26px 22px;margin-bottom:8px;">
      <div style="color:#a78bca;font-size:10px;font-weight:700;letter-spacing:3.5px;text-transform:uppercase;text-align:center;margin-bottom:16px;">One-Time Code — Valid 10 Minutes</div>
      <div style="background:#ffffff;border:2px solid rgba(109,40,217,.25);border-radius:16px;padding:18px 14px;text-align:center;">
        <span class="otp-num" style="font-size:36px;font-weight:900;letter-spacing:10px;color:#3b0764;font-family:'Courier New',Courier,monospace;display:block;">${o}</span>
      </div>
      <p style="font-size:13px;color:#dc2626;font-weight:700;text-align:center;margin:14px 0 2px;">Expires in 10 minutes</p>
      <p style="font-size:11px;color:#f87171;text-align:center;margin:0;">Do not share this code with anyone</p>
    </div>
    <p style="color:#a78bca;font-size:12px;text-align:center;margin:16px 0 0;line-height:1.65;">Enter this code on the ${escHtml(appName)} sign-up page to verify your address.<br>Didn't request this? You can safely ignore this email.</p>
  </td></tr>
  <tr><td align="center" style="padding:18px 32px 26px;background:#faf8ff;border-top:1px solid #f3f4f6;">
    <p style="margin:0 0 8px;">${HEART_SM}&nbsp;<span style="font-size:11.5px;font-weight:800;color:#7c3aed;">Developed by Adrashtra</span> &middot; <span style="font-size:11.5px;font-weight:800;color:#db2777;">Loved by India</span>&nbsp;${HEART_SM}</p>
    <p style="color:#a78bca;font-size:10.5px;margin:0;">&copy; 2026 ${escHtml(appName)}&trade; &middot; All rights reserved.</p>
  </td></tr>
  <tr><td style="height:5px;padding:0;line-height:0;font-size:0;background:linear-gradient(90deg,#6d28d9,#9333ea,#c084fc,#e879f9,#f472b6,#e879f9,#c084fc,#9333ea,#6d28d9);">&nbsp;</td></tr>
</table></td></tr></table></body></html>`;
}

export function buildResetHtml(appName, name, email, link) {
  const n = escHtml(name || 'there');
  const e = escHtml(email || '');
  const l = String(link || '#');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${escHtml(appName)} – Reset Your Password</title></head>
<body style="margin:0;padding:0;background:#ede9f9;font-family:Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(155deg,#f3eeff 0%,#ede9f9 50%,#e8e4f6 100%);min-height:100vh;">
<tr><td align="center" style="padding:32px 12px;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:24px;border:1px solid rgba(139,92,246,.16);box-shadow:0 20px 64px rgba(109,40,217,.13);overflow:hidden;">
  <tr><td style="height:5px;padding:0;line-height:0;font-size:0;background:linear-gradient(90deg,#6d28d9,#9333ea,#c084fc,#e879f9,#f472b6,#e879f9,#c084fc,#9333ea,#6d28d9);">&nbsp;</td></tr>
  <tr><td align="center" style="padding:36px 32px 22px;background:linear-gradient(180deg,#faf8ff 0%,#f5f0ff 50%,#fff 100%);">
    <div style="font-size:28px;font-weight:900;margin:0 0 5px;color:#6d28d9;">${escHtml(appName)}</div>
    <div style="color:#a78bca;font-size:11px;letter-spacing:3.5px;text-transform:uppercase;font-weight:700;">Password Reset</div>
  </td></tr>
  <tr><td style="padding:32px 36px 28px;">
    <h1 style="margin:0 0 10px;font-size:23px;font-weight:800;color:#2d1b4e;text-align:center;">Password Reset Request</h1>
    <p style="margin:0 0 24px;font-size:14px;color:#7e6ca8;text-align:center;">We received a request to reset the password for your ${escHtml(appName)} account.</p>
    <p style="margin:0 0 7px;font-size:15px;color:#3d2565;font-weight:700;">Hi ${n},</p>
    <p style="margin:0 0 26px;font-size:14px;color:#6b5b8a;line-height:1.7;">Someone requested a password reset for the account associated with <strong style="color:#7c3aed;">${e}</strong>. If this was you, click the button below to set a new secure password.</p>
    <table cellpadding="0" cellspacing="0" border="0" style="margin:0 auto 26px;width:100%;"><tr><td align="center">
      <a href="${escHtml(l)}" target="_blank" style="display:inline-block;background:linear-gradient(135deg,#7c3aed 0%,#9333ea 55%,#c084fc 100%);color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:17px 40px;border-radius:16px;width:100%;box-sizing:border-box;text-align:center;">&#128273;&nbsp; Reset My Password</a>
    </td></tr></table>
    <div style="background:rgba(109,40,217,.05);border:1px solid rgba(139,92,246,.15);border-radius:14px;padding:16px 18px;margin-bottom:20px;">
      <p style="margin:0;font-size:13px;color:#5b21b6;font-weight:700;">Link expires in 1 hour</p>
      <p style="margin:3px 0 0;font-size:12px;color:#7e6ca8;">For your security, this reset link is valid for 60 minutes from when it was requested.</p>
    </div>
    <p style="margin:0 0 10px;font-size:11px;color:#a78bca;">If the button above doesn't work, copy and paste this URL into your browser:</p>
    <p style="margin:0;font-size:10px;color:#b09ed4;word-break:break-all;">${escHtml(l)}</p>
  </td></tr>
  <tr><td align="center" style="padding:20px 32px 28px;background:#faf8ff;border-top:1px solid #f3f4f6;">
    <p style="margin:0 0 8px;">${HEART_SM}&nbsp;<span style="font-size:11.5px;font-weight:800;color:#7c3aed;">Developed by Adrashtra</span> &middot; <span style="font-size:11.5px;font-weight:800;color:#db2777;">Loved by India</span>&nbsp;${HEART_SM}</p>
    <p style="margin:0;font-size:10px;color:#a78bca;">&copy; 2026 ${escHtml(appName)}&trade; &middot; India's Premium Chat Community &middot; All rights reserved.</p>
  </td></tr>
  <tr><td style="height:5px;padding:0;line-height:0;font-size:0;background:linear-gradient(90deg,#6d28d9,#9333ea,#c084fc,#e879f9,#f472b6,#e879f9,#c084fc,#9333ea,#6d28d9);">&nbsp;</td></tr>
</table></td></tr></table></body></html>`;
}

export function buildVerifyHtml(appName, name, email, link) {
  const n = escHtml(name || 'there');
  const e = escHtml(email || '');
  const l = String(link || '#');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${escHtml(appName)} – Verify Your Email</title></head>
<body style="margin:0;padding:0;background:#ede9f9;font-family:Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(155deg,#f3eeff 0%,#ede9f9 50%,#e8e4f6 100%);min-height:100vh;">
<tr><td align="center" style="padding:32px 12px;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:24px;border:1px solid rgba(139,92,246,.16);box-shadow:0 20px 64px rgba(109,40,217,.13);overflow:hidden;">
  <tr><td style="height:5px;padding:0;line-height:0;font-size:0;background:linear-gradient(90deg,#6d28d9,#9333ea,#c084fc,#e879f9,#f472b6,#e879f9,#c084fc,#9333ea,#6d28d9);">&nbsp;</td></tr>
  <tr><td align="center" style="padding:36px 32px 22px;background:linear-gradient(180deg,#faf8ff 0%,#f5f0ff 50%,#fff 100%);">
    <div style="font-size:28px;font-weight:900;margin:0 0 5px;color:#6d28d9;">${escHtml(appName)}</div>
    <div style="color:#a78bca;font-size:11px;letter-spacing:3.5px;text-transform:uppercase;font-weight:700;">Email Verification</div>
  </td></tr>
  <tr><td style="padding:32px 36px 28px;">
    <h1 style="margin:0 0 10px;font-size:23px;font-weight:800;color:#2d1b4e;text-align:center;">Confirm Your Email Address</h1>
    <p style="margin:0 0 24px;font-size:14px;color:#7e6ca8;text-align:center;">You're one click away from unlocking your full ${escHtml(appName)} experience.</p>
    <p style="margin:0 0 7px;font-size:15px;color:#3d2565;font-weight:700;">Hi ${n},</p>
    <p style="margin:0 0 26px;font-size:14px;color:#6b5b8a;line-height:1.7;">We received a request to verify the email address <strong style="color:#7c3aed;">${e}</strong> for your ${escHtml(appName)} account. Click the button below to confirm your address and activate your account.</p>
    <table cellpadding="0" cellspacing="0" border="0" style="margin:0 auto 26px;width:100%;"><tr><td align="center">
      <a href="${escHtml(l)}" target="_blank" style="display:inline-block;background:linear-gradient(135deg,#7c3aed 0%,#9333ea 55%,#c084fc 100%);color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:17px 40px;border-radius:16px;width:100%;box-sizing:border-box;text-align:center;">&#10003;&nbsp; Verify My Email Address</a>
    </td></tr></table>
    <div style="background:rgba(109,40,217,.04);border:1px solid rgba(139,92,246,.15);border-radius:12px;padding:14px 18px;margin-bottom:20px;">
      <p style="margin:0;font-size:13px;color:#5b21b6;font-weight:700;">Link expires in 24 hours</p>
      <p style="margin:3px 0 0;font-size:12px;color:#7e6ca8;">If you didn't create a ${escHtml(appName)} account, you can safely ignore this email.</p>
    </div>
    <p style="margin:0 0 10px;font-size:11px;color:#a78bca;">If the button above doesn't work, copy and paste this URL into your browser:</p>
    <p style="margin:0;font-size:10px;color:#b09ed4;word-break:break-all;">${escHtml(l)}</p>
  </td></tr>
  <tr><td align="center" style="padding:20px 32px 28px;background:#faf8ff;border-top:1px solid #f3f4f6;">
    <p style="margin:0 0 8px;">${HEART_SM}&nbsp;<span style="font-size:11.5px;font-weight:800;color:#7c3aed;">Developed by Adrashtra</span> &middot; <span style="font-size:11.5px;font-weight:800;color:#db2777;">Loved by India</span>&nbsp;${HEART_SM}</p>
    <p style="margin:0;font-size:10px;color:#a78bca;">&copy; 2026 ${escHtml(appName)}&trade; &middot; All rights reserved.</p>
  </td></tr>
  <tr><td style="height:5px;padding:0;line-height:0;font-size:0;background:linear-gradient(90deg,#6d28d9,#9333ea,#c084fc,#e879f9,#f472b6,#e879f9,#c084fc,#9333ea,#6d28d9);">&nbsp;</td></tr>
</table></td></tr></table></body></html>`;
}
