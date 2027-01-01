import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Runs the real Edge Function handler. Only Deno, the signature check and Resend are faked.
vi.mock('npm:standardwebhooks@1.0.0', () => ({
  Webhook: class {
    verify(body: string) {
      return JSON.parse(body);
    }
  },
}));

const FUNCTION = pathToFileURL(resolve(import.meta.dirname, '../../supabase/functions/send-auth-email/index.ts')).href;
let handler: (req: Request) => Promise<Response>;
let sent: { to: string; subject: string }[];

beforeEach(async () => {
  sent = [];
  vi.stubGlobal('Deno', {
    env: { get: (key: string) => `test-${key}` },
    serve: (fn: typeof handler) => void (handler = fn),
  });
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    return Response.json({ id: 'test' });
  });
  vi.resetModules();
  await import(/* @vite-ignore */ FUNCTION);
});

afterEach(() => vi.unstubAllGlobals());

const hook = (email_action_type: string, user: object = {}) =>
  handler(new Request('https://x.test', {
    method: 'POST',
    body: JSON.stringify({ user: { email: 'me@x.edu', ...user }, email_data: { token: '123456', email_action_type } }),
  }));

it.each(['signup', 'magiclink'])('emails the sign-in code (%s)', async (type) => {
  expect((await hook(type)).status).toBe(200);
  expect(sent).toMatchObject([{ to: 'me@x.edu', subject: 'Your ProfNudge code: 123456' }]);
});

it('never sends the code for a new address to the old one', async () => {
  // With "Secure email change" off, this token proves ownership of new_email. Sending it to the current
  // address would let anyone move their account, and its reminder emails, onto someone else's address.
  expect((await hook('email_change', { new_email: 'victim@x.edu' })).status).toBe(400);
  expect(sent).toEqual([]);
});
