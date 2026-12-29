// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const html = readFileSync(resolve(import.meta.dirname, '../../docs/confirm.html'), 'utf8');
const style = html.match(/<style>([\s\S]*?)<\/style>/)![1]!;
const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
const bodyHtml = html.match(/<body>([\s\S]*?)<script>/)![1]!;

function relativeLuminance(hex: string): number {
  const raw = hex.replace('#', '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const s = parseInt(full.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(a: string, b: string): number {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (l1! + 0.05) / (l2! + 0.05);
}

function mountConfirm(query = '?a=done&t=prof-1&k=sig-123') {
  window.history.replaceState({}, '', `/confirm.html${query}`);
  document.body.innerHTML = bodyHtml;
  new Function(script)();
  return {
    title: document.getElementById('title')!,
    msg: document.getElementById('msg')!,
    go: document.getElementById('go') as HTMLButtonElement,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('docs/confirm.html', () => {
  it('shows server error instead of connection error when the response is not JSON (e.g. 502 HTML)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })),
    );
    const { title, msg, go } = mountConfirm();
    go.click();

    await vi.waitFor(() => expect(msg.textContent).toBe('Something went wrong. Please try again later.'));
    expect(title.textContent).toBe('Something went wrong');
    expect(go.hidden).toBe(false);
    expect(go.disabled).toBe(false);
  });

  it('shows connection error when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const { title, msg, go } = mountConfirm();
    go.click();

    await vi.waitFor(() => expect(msg.textContent).toBe('Check your connection and try again.'));
    expect(title.textContent).toBe('Something went wrong');
    expect(go.hidden).toBe(false);
    expect(go.disabled).toBe(false);
  });

  it('hides the button and shows Done on a successful JSON response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({ ok: true, message: 'Nothing to change — this professor is already marked as reviewed.' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { title, msg, go } = mountConfirm();
    go.click();

    await vi.waitFor(() => expect(title.textContent).toBe('Done'));
    expect(fetchMock).toHaveBeenCalledWith(
      'https://rgivwacrvekhghiihdgl.supabase.co/functions/v1/nudge-action?a=done&t=prof-1&k=sig-123',
      { method: 'POST', headers: { 'Content-Type': 'text/plain' } },
    );
    expect(msg.textContent).toBe('Nothing to change — this professor is already marked as reviewed.');
    expect(go.hidden).toBe(true);
    expect(go.disabled).toBe(false);
  });

  it('honors a valid ?api= override and rejects non-Supabase API hosts', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true, message: 'Skipped.' }));
    vi.stubGlobal('fetch', fetchMock);
    const { title, go } = mountConfirm('?a=skip&t=prof-2&k=sig-456&api=https://custom123.supabase.co');
    go.click();

    await vi.waitFor(() => expect(title.textContent).toBe('Done'));
    expect(fetchMock).toHaveBeenCalledWith(
      'https://custom123.supabase.co/functions/v1/nudge-action?a=skip&t=prof-2&k=sig-456',
      { method: 'POST', headers: { 'Content-Type': 'text/plain' } },
    );

    const invalid = mountConfirm('?a=skip&t=prof-2&k=sig-456&api=https://evil.example.com');
    expect(invalid.title.textContent).toBe('Link expired or invalid');
    expect(invalid.go.hidden).toBe(true);
  });

  it('marks the status message as a polite ARIA live region', () => {
    const { msg } = mountConfirm();
    expect(msg.getAttribute('role')).toBe('status');
    expect(msg.getAttribute('aria-live')).toBe('polite');
  });

  it('meets WCAG AA (>= 4.5:1) button text contrast in both light and dark modes', () => {
    const lightRoot = style.match(/:root\s*\{([^}]+)\}/)![1]!;
    const darkRoot = style.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]+)\}/)![1]!;
    const buttonRule = style.match(/button\s*\{([^}]+)\}/)![1]!;

    expect(buttonRule).toContain('background: var(--accent)');
    expect(buttonRule).toContain('color: var(--accent-fg)');

    const lightBg = lightRoot.match(/--accent:\s*(#[0-9a-fA-F]{3,6})/)![1]!;
    const lightFg = lightRoot.match(/--accent-fg:\s*(#[0-9a-fA-F]{3,6})/)![1]!;
    const darkBg = darkRoot.match(/--accent:\s*(#[0-9a-fA-F]{3,6})/)![1]!;
    const darkFg = darkRoot.match(/--accent-fg:\s*(#[0-9a-fA-F]{3,6})/)![1]!;

    expect(contrastRatio(lightBg, lightFg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkBg, darkFg)).toBeGreaterThanOrEqual(4.5);
  });
});
