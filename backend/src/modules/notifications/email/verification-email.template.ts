/**
 * Rich HTML layout for the sign-up email verification message.
 *
 * The outbox stores a rendered plain-text body (so the in-app inbox remains plain
 * text and admin template overrides keep working). At delivery time this module wraps
 * that body in the branded email layout, promotes the verification URL into a
 * primary button and repeats it as a copyable link for clients that block buttons.
 */
export interface VerificationEmailTemplateInput {
  subject?: string | null;
  body: string;
  recipientEmail?: string | null;
  payload?: unknown;
}

interface EmailContext {
  name: string | null;
  actionUrl: string | null;
  expiryHours: string | null;
  supportEmail: string;
}

const COLORS = {
  page: '#f3f4f6',
  surface: '#ffffff',
  ink: '#111827',
  muted: '#4b5563',
  faint: '#6b7280',
  ghost: '#9ca3af',
  line: '#e5e7eb',
  brand: '#ff5c39',
  brandHover: '#e04a32',
  brandTint: '#fff7f4',
  brandBorder: '#ffd7cc',
  navy: '#161c2d',
};

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO_STACK = "Consolas, Menlo, Monaco, 'Courier New', monospace";

export function renderVerificationEmailHtml(input: VerificationEmailTemplateInput): string {
  const payload = isRecord(input.payload) ? input.payload : {};
  const context = resolveContext(input, payload);
  const parsed = parseBody(input.body, context.actionUrl);
  const greeting = context.name ? `Hi ${context.name},` : (parsed.greeting ?? 'Hi there,');
  const paragraphs = parsed.paragraphs.length
    ? parsed.paragraphs
    : [
        `Thanks for signing up for Metrispot! Please verify your email address to activate your account and enable sign in.${context.expiryHours ? ` This verification link expires in ${context.expiryHours} hours and can only be used once.` : ''}`,
      ];
  const closing = parsed.paragraphs.length
    ? paragraphs.slice(1)
    : [`If you did not create a Metrispot account, you can safely ignore this email or contact ${context.supportEmail}.`];
  const intro = paragraphs[0];

  const preheader = context.actionUrl
    ? `Verify your email address to activate your Metrispot account${context.expiryHours ? `. This link expires in ${context.expiryHours} hours.` : '.'}`
    : 'Verify your email address to activate your Metrispot account.';

  const year = new Date().getFullYear();
  const title = escapeHtml(input.subject ?? 'Verify your Metrispot email address');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:${COLORS.page};color:${COLORS.ink};font-family:${FONT_STACK};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${COLORS.page};">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.page}" style="width:100%;background-color:${COLORS.page};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:${COLORS.surface};border:1px solid ${COLORS.line};border-radius:16px;overflow:hidden;">
          <tr>
            <td height="4" bgcolor="${COLORS.brand}" style="height:4px;line-height:4px;font-size:0;background-color:${COLORS.brand};">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:26px 32px 22px 32px;border-bottom:1px solid ${COLORS.line};">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="34" height="34" align="center" valign="middle" bgcolor="${COLORS.brand}" style="width:34px;height:34px;border-radius:9px;background-color:${COLORS.brand};color:#ffffff;font-family:${FONT_STACK};font-size:17px;font-weight:700;line-height:34px;text-align:center;">M</td>
                  <td style="padding-left:10px;font-family:${FONT_STACK};font-size:20px;font-weight:700;letter-spacing:-0.2px;color:${COLORS.navy};">Metrispot</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 32px 8px 32px;">
              <p style="margin:0 0 14px 0;font-family:${FONT_STACK};font-size:20px;line-height:28px;font-weight:700;color:${COLORS.ink};">${escapeHtml(greeting)}</p>
              <p style="margin:0;font-family:${FONT_STACK};font-size:15px;line-height:24px;color:${COLORS.muted};">${renderInline(intro)}</p>
              ${context.actionUrl ? renderAction(context.actionUrl) : ''}
              ${closing
                .map(
                  (paragraph) =>
                    `<p style="margin:16px 0 0 0;font-family:${FONT_STACK};font-size:15px;line-height:24px;color:${COLORS.muted};">${renderInline(paragraph)}</p>`,
                )
                .join('\n              ')}
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px 26px 32px;">
              <div style="height:1px;line-height:1px;font-size:0;background-color:${COLORS.line};">&nbsp;</div>
              <p style="margin:16px 0 6px 0;font-family:${FONT_STACK};font-size:12px;line-height:18px;color:${COLORS.faint};">You are receiving this email because a Metrispot account was created with this address.</p>
              <p style="margin:0;font-family:${FONT_STACK};font-size:12px;line-height:18px;color:${COLORS.faint};">Need help? Contact <a href="mailto:${escapeHtml(context.supportEmail)}" style="color:${COLORS.brandHover};text-decoration:underline;">${escapeHtml(context.supportEmail)}</a>.</p>
              <p style="margin:12px 0 0 0;font-family:${FONT_STACK};font-size:11px;line-height:16px;color:${COLORS.ghost};">&copy; ${year} Metrispot. All rights reserved.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderAction(actionUrl: string): string {
  const href = escapeHtml(actionUrl);
  // Keep the full URL (token included) visible so it can be copied verbatim.
  const visibleUrl = href;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0 0;">
                <tr>
                  <td align="center" bgcolor="${COLORS.brand}" style="border-radius:10px;background-color:${COLORS.brand};mso-padding-alt:14px 32px;">
                    <a href="${href}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 32px;border-radius:10px;background-color:${COLORS.brand};color:#ffffff;font-family:${FONT_STACK};font-size:15px;font-weight:600;line-height:20px;text-decoration:none;">Verify my email address</a>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:24px 0 0 0;">
                <tr>
                  <td style="padding:14px 16px;background-color:${COLORS.brandTint};border:1px solid ${COLORS.brandBorder};border-radius:10px;">
                    <p style="margin:0;font-family:${FONT_STACK};font-size:13px;line-height:20px;font-weight:600;color:${COLORS.navy};">Button not working?</p>
                    <p style="margin:4px 0 10px 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${COLORS.faint};">Copy this verification link and paste it into your browser:</p>
                    <div style="padding:10px 12px;background-color:${COLORS.surface};border:1px solid ${COLORS.line};border-radius:8px;font-family:${MONO_STACK};font-size:12px;line-height:18px;color:${COLORS.ink};word-break:break-all;overflow-wrap:anywhere;-webkit-user-select:all;user-select:all;"><a href="${href}" target="_blank" rel="noopener noreferrer" title="Select to copy this link" style="color:${COLORS.navy};text-decoration:underline;">${visibleUrl}</a></div>
                    <p style="margin:8px 0 0 0;font-family:${FONT_STACK};font-size:12px;line-height:18px;color:${COLORS.faint};">Select the link above to copy it.</p>
                  </td>
                </tr>
              </table>`;
}

function resolveContext(input: VerificationEmailTemplateInput, payload: Record<string, unknown>): EmailContext {
  const body = input.body ?? '';
  const payloadName = stringValue(payload.user_name);
  const actionUrl = safeUrl(stringValue(payload.action_url)) ?? extractUrl(body);
  const expiryHours =
    stringValue(payload.expiry_hours) ??
    body.match(/expires?\s+in\s+(\d+)\s*hours?/i)?.[1] ??
    null;
  const supportEmail =
    validEmail(stringValue(payload.support_email)) ??
    body.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ??
    'support@metrispot.com';

  return {
    name: payloadName,
    actionUrl,
    expiryHours,
    supportEmail,
  };
}

function parseBody(
  body: string,
  actionUrl: string | null,
): { greeting: string | null; paragraphs: string[] } {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  let greeting: string | null = null;
  const greetingIndex = lines.findIndex((line) => line.trim().length > 0);
  if (greetingIndex >= 0) {
    const first = lines[greetingIndex].trim();
    if (/^(hi|hello|hey|dear)\b/i.test(first) && first.length <= 120) {
      greeting = first;
      lines.splice(greetingIndex, 1);
    }
  }

  const paragraphs: string[] = [];
  let buffer: string[] = [];
  const flush = () => {
    const paragraph = buffer.join('\n').trim();
    if (paragraph) paragraphs.push(paragraph);
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    // The rendered action line is replaced by the button and copyable link below.
    if (
      (actionUrl && trimmed.includes(actionUrl)) ||
      /^verify(?:\s+(?:my|your))?\s+email(?:\s+address)?\s*:/i.test(trimmed) ||
      /^https?:\/\/\S+$/i.test(trimmed)
    ) {
      flush();
      continue;
    }
    buffer.push(trimmed);
  }
  flush();

  return { greeting, paragraphs };
}

function renderInline(text: string): string {
  const tokenPattern = /(https?:\/\/[^\s<>"']+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
  let html = '';
  let lastIndex = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    html += escapeHtml(text.slice(lastIndex, index)).replace(/\n/g, '<br>');
    const raw = match[0];
    let value = raw;
    let trailing = '';
    while (/[.,;:!?)]$/.test(value)) {
      trailing = value.slice(-1) + trailing;
      value = value.slice(0, -1);
    }
    if (match[1]) {
      const href = escapeHtml(value);
      html += `<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:${COLORS.brandHover};text-decoration:underline;word-break:break-all;">${escapeHtml(value)}</a>`;
    } else {
      const email = escapeHtml(value);
      html += `<a href="mailto:${email}" style="color:${COLORS.brandHover};text-decoration:underline;">${email}</a>`;
    }
    html += escapeHtml(trailing);
    lastIndex = index + raw.length;
  }
  html += escapeHtml(text.slice(lastIndex)).replace(/\n/g, '<br>');
  return html;
}

function extractUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  let value = match[0];
  while (/[.,;:!?)]$/.test(value)) value = value.slice(0, -1);
  return safeUrl(value);
}

function safeUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function validEmail(value: string | null): string | null {
  if (!value) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

function stringValue(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
