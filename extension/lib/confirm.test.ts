// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const html = readFileSync(resolve(import.meta.dirname, '../../docs/confirm.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
const bodyHtml = html.match(/<body>([\s\S]*?)<script>/)![1]!;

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
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({ ok: true, message: 'Nothing to change — this professor is already marked as reviewed.' }),
      ),
    );
    const { title, msg, go } = mountConfirm();
    go.click();

    await vi.waitFor(() => expect(title.textContent).toBe('Done'));
    expect(msg.textContent).toBe('Nothing to change — this professor is already marked as reviewed.');
    expect(go.hidden).toBe(true);
    expect(go.disabled).toBe(false);
  });
});
