import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actionUrl,
  confirmUrl,
  sign,
  verify,
  type Action,
} from '../../supabase/functions/_shared/tokens.ts';

declare global {
  // Minimal Deno global for type-checking supabase/functions/_shared/tokens.ts under Node/Vitest.
  var Deno: { env: { get(key: string): string | undefined } };
}

const SECRET = 'a'.repeat(32);
const OTHER_SECRET = 'b'.repeat(32);

let env: Record<string, string | undefined>;

async function fullHmacBase64Url(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

beforeEach(() => {
  env = {
    ACTION_SECRET: SECRET,
    SUPABASE_URL: 'https://demo.supabase.co',
    CONFIRM_URL: 'https://example.github.io/ProfNudge/confirm.html',
  };
  vi.stubGlobal('Deno', { env: { get: (key: string) => env[key] } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('email action tokens', () => {
  it.each<Action>(['done', 'skip', 'unsub'])('signs and verifies a 22-character base64url token for %s', async (action) => {
    const token = await sign(action, 'row-123');
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await verify(action, 'row-123', token)).toBe(true);
  });

  it('rejects tokens for the wrong action, target, secret, or tampered bytes', async () => {
    const token = await sign('done', 'row-123');
    const tampered = `${token[0] === 'a' ? 'b' : 'a'}${token.slice(1)}`;

    expect(await verify('skip', 'row-123', token)).toBe(false);
    expect(await verify('done', 'row-456', token)).toBe(false);
    expect(await verify('done', 'row-123', tampered)).toBe(false);
    expect(await verify('done', 'row-123', '')).toBe(false);

    env.ACTION_SECRET = OTHER_SECRET;
    expect(await verify('done', 'row-123', token)).toBe(false);
  });

  it('still accepts legacy full-length 43-character HMAC tokens', async () => {
    const full = await fullHmacBase64Url(SECRET, 'unsub:user-99');
    expect(full).toHaveLength(43);
    expect(await verify('unsub', 'user-99', full)).toBe(true);
    expect(await verify('unsub', 'user-99', full.slice(0, 30))).toBe(false);
    expect(await verify('done', 'user-99', full)).toBe(false);
  });

  it('rejects missing or short ACTION_SECRET (sign throws, verify returns false)', async () => {
    for (const bad of [undefined, '', 'short-secret-under-32-chars']) {
      env.ACTION_SECRET = bad;
      await expect(sign('done', 'row-1')).rejects.toThrow('ACTION_SECRET must be set (32+ chars)');
      expect(await verify('done', 'row-1', 'anything')).toBe(false);
    }
  });

  it('builds signed actionUrl and confirmUrl links, falling back when CONFIRM_URL is unset', async () => {
    const direct = new URL(await actionUrl('unsub', 'user/1?x=2'));
    expect(`${direct.origin}${direct.pathname}`).toBe('https://demo.supabase.co/functions/v1/nudge-action');
    expect(direct.searchParams.get('a')).toBe('unsub');
    expect(direct.searchParams.get('t')).toBe('user/1?x=2');
    expect(await verify('unsub', 'user/1?x=2', direct.searchParams.get('k')!)).toBe(true);

    const confirmed = new URL(await confirmUrl('done', 'row-42'));
    expect(`${confirmed.origin}${confirmed.pathname}`).toBe('https://example.github.io/ProfNudge/confirm.html');
    expect(confirmed.searchParams.get('a')).toBe('done');
    expect(confirmed.searchParams.get('t')).toBe('row-42');
    expect(await verify('done', 'row-42', confirmed.searchParams.get('k')!)).toBe(true);

    delete env.CONFIRM_URL;
    expect(await confirmUrl('skip', 'row-42')).toBe(await actionUrl('skip', 'row-42'));
  });
});
