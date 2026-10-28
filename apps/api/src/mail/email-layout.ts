import { escapeHtml } from './escape-html';

export interface EmailContent {
  /** The document <title> (clients show it in some previews; usually the subject). */
  title: string;
  /** Hidden text shown after the subject in inbox lists. */
  preheader: string;
  heading: string;
  /** Plain strings; each becomes one paragraph. */
  paragraphs: string[];
  cta: { label: string; url: string };
  footer: string;
}

// Design tokens. Contrast (WCAG): brand/white 7.90:1, heading 17.85:1, body 10.35:1 and
// footer 4.76:1 on the white card. Every text sits on the card, never on the page background
// (#64748b on #f1f5f9 would be only 4.34:1).
const PAGE_BG = '#f1f5f9';
const CARD_BG = '#ffffff';
const BORDER = '#e2e8f0';
const BRAND = '#4338ca';
const HEADING = '#0f172a';
const BODY = '#334155';
const MUTED = '#64748b';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const TABLE = 'role="presentation" cellspacing="0" cellpadding="0" border="0"';

/**
 * One branded, accessible email: table layout (max 600 px), inline styles only, no images or
 * external assets, a bulletproof CTA (a table cell holding a real link) and a plain-text part
 * that carries the whole message. Every input is escaped.
 */
export function renderEmail(input: EmailContent): { html: string; text: string } {
  if (!/^https?:\/\//i.test(input.cta.url)) {
    throw new Error('renderEmail: the CTA URL must be http(s)');
  }
  const e = escapeHtml;
  const paragraphs = input.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;color:${BODY};font-size:16px;line-height:24px;">${e(p)}</p>`,
    )
    .join('');

  const html =
    '<!DOCTYPE html>' +
    '<html lang="en">' +
    '<head>' +
    '<meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="color-scheme" content="light">' +
    '<meta name="supported-color-schemes" content="light">' +
    `<title>${e(input.title)}</title>` +
    '</head>' +
    `<body style="margin:0;padding:0;background-color:${PAGE_BG};">` +
    // Preheader: hidden in the body, shown by inbox lists next to the subject.
    `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${PAGE_BG};">` +
    `${e(input.preheader)}${'&#8204;&nbsp;'.repeat(40)}</div>` +
    `<table ${TABLE} width="100%" style="width:100%;background-color:${PAGE_BG};">` +
    '<tr><td align="center" style="padding:24px 12px;">' +
    `<table ${TABLE} width="100%" style="width:100%;max-width:600px;background-color:${CARD_BG};border:1px solid ${BORDER};border-radius:12px;">` +
    `<tr><td style="padding:32px;font-family:${FONT};">` +
    // Header: the wordmark (text, not an image).
    `<p style="margin:0 0 24px;color:${BRAND};font-size:20px;line-height:28px;font-weight:700;">ShiftSwap</p>` +
    `<h1 style="margin:0 0 16px;color:${HEADING};font-size:20px;line-height:28px;font-weight:700;">${e(input.heading)}</h1>` +
    paragraphs +
    // Bulletproof button: the cell carries the colour, the link carries padding and label.
    `<table ${TABLE} style="margin:8px 0 0;"><tr>` +
    `<td style="border-radius:8px;background-color:${BRAND};">` +
    `<a href="${e(input.cta.url)}" target="_blank" style="display:inline-block;padding:12px 20px;border-radius:8px;background-color:${BRAND};color:#ffffff;font-family:${FONT};font-size:16px;line-height:24px;font-weight:700;text-decoration:none;">${e(input.cta.label)}</a>` +
    '</td></tr></table>' +
    `<p style="margin:32px 0 0;padding:16px 0 0;border-top:1px solid ${BORDER};color:${MUTED};font-size:13px;line-height:20px;">${e(input.footer)}</p>` +
    '</td></tr></table>' +
    '</td></tr></table>' +
    '</body></html>';

  const text = [
    input.heading,
    '',
    ...input.paragraphs.flatMap((p) => [p, '']),
    `${input.cta.label}: ${input.cta.url}`,
    '',
    input.footer,
  ].join('\n');

  return { html, text };
}
