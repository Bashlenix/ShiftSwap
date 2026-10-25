import { renderEmail } from './email-layout';

const HOSTILE = '<img src=x onerror=alert(1)>';

const input = {
  title: 'Café Lindenhof: Lukas Wolf accepted your offer',
  preheader: 'Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00.',
  heading: 'Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00.',
  paragraphs: ['Shift: Fri 6 Nov, 18:00–23:00 (Café Lindenhof)', 'A second paragraph.'],
  cta: { label: 'Open ShiftSwap', url: 'https://app.example.com/orgs/o1/offers/x?a=1&b=2' },
  footer: 'You get this email because you are a member of Café Lindenhof on ShiftSwap.',
};

/** The visible text of an HTML fragment (tags dropped, the few entities we emit decoded). */
const visibleText = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ');

describe('renderEmail', () => {
  const { html, text } = renderEmail(input);

  it('is a complete English document with title, colour scheme and a 600 px column', () => {
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain('<html lang="en"');
    expect(html).toContain(`<title>${'Café Lindenhof: Lukas Wolf accepted your offer'}</title>`);
    expect(html).toContain('<meta name="color-scheme" content="light">');
    expect(html).toContain('<meta name="supported-color-schemes" content="light">');
    expect(html).toContain('max-width:600px');
  });

  it('has a hidden preheader holding the preheader text', () => {
    const m = html.match(/<div style="display:none;[^"]*">([^<]*)/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain('Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00.');
  });

  it('renders the heading, every paragraph and the footer as text', () => {
    const visible = visibleText(html);
    expect(html).toMatch(
      /<h1[^>]*>Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00\.<\/h1>/,
    );
    for (const p of input.paragraphs) expect(visible).toContain(p);
    expect(visible).toContain(input.footer);
    expect(visible).toContain('ShiftSwap');
  });

  it('has a bulletproof CTA: a table cell with an escaped link and visible label', () => {
    expect(html).toMatch(
      /<td[^>]*background-color:#4338ca[^>]*><a href="https:\/\/app\.example\.com\/orgs\/o1\/offers\/x\?a=1&amp;b=2"[^>]*>Open ShiftSwap<\/a><\/td>/,
    );
  });

  it('uses inline styles, layout tables and no images, scripts or other URLs', () => {
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<link/i);
    expect(html).not.toMatch(/class=/);
    expect(html.replaceAll('https://app.example.com/orgs/o1/offers/x?a=1&amp;b=2', '')).not.toMatch(
      /http/i,
    );
    const tables = html.match(/<table[^>]*>/g) ?? [];
    expect(tables.length).toBeGreaterThan(0);
    for (const t of tables) expect(t).toContain('role="presentation"');
  });

  it('uses the design tokens', () => {
    for (const token of [
      'background-color:#f1f5f9',
      'border:1px solid #e2e8f0',
      'border-radius:12px',
      'padding:32px',
      'color:#4338ca',
      'font-size:20px',
      'color:#0f172a',
      'color:#334155',
      'font-size:16px',
      'line-height:24px',
      'padding:12px 20px',
      'border-radius:8px',
      'color:#64748b',
      'font-size:13px',
    ]) {
      expect(html).toContain(token);
    }
  });

  it('escapes every input, including a hostile name', () => {
    const out = renderEmail({
      title: `T ${HOSTILE}`,
      preheader: `P ${HOSTILE}`,
      heading: `H ${HOSTILE}`,
      paragraphs: [`B ${HOSTILE}`],
      cta: { label: `L ${HOSTILE}`, url: 'https://x.test/"><script>alert(1)</script>' },
      footer: `F ${HOSTILE}`,
    });
    expect(out.html).not.toContain(HOSTILE);
    expect(out.html).not.toMatch(/<img|<script/i);
    expect(out.html.match(/&lt;img src=x onerror=alert\(1\)&gt;/g)).toHaveLength(6);
    expect(out.html).toContain('href="https://x.test/&quot;&gt;&lt;script&gt;');
  });

  it('refuses a CTA URL that is not http(s)', () => {
    expect(() =>
      renderEmail({ ...input, cta: { label: 'x', url: 'javascript:alert(1)' } }),
    ).toThrow();
  });

  it('builds the plain-text part: heading, paragraphs, CTA with URL, footer', () => {
    expect(text).toBe(
      [
        'Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00.',
        '',
        'Shift: Fri 6 Nov, 18:00–23:00 (Café Lindenhof)',
        '',
        'A second paragraph.',
        '',
        'Open ShiftSwap: https://app.example.com/orgs/o1/offers/x?a=1&b=2',
        '',
        'You get this email because you are a member of Café Lindenhof on ShiftSwap.',
      ].join('\n'),
    );
  });

  it('reads in order with styles stripped (Review Focus 5)', () => {
    const visible = visibleText(html.replace(/<div style="display:none;[^"]*">[^<]*<\/div>/, ''));
    const order = [
      'ShiftSwap',
      input.heading,
      input.paragraphs[0],
      input.paragraphs[1],
      'Open ShiftSwap',
      input.footer,
    ].map((s) => visible.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
