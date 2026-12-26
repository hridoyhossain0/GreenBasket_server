import test, { before, after, beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import '../../payments/__tests__/testEnv.ts';
import { ObjectId } from 'mongodb';
import db, { mongoClient } from '../../../config/db.ts';

const getFreePort = () => new Promise<number>((resolve, reject) => {
  const srv = createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => {
    const addr = srv.address();
    if (!addr || typeof addr === 'string') {
      srv.close();
      reject(new Error('Could not allocate port'));
      return;
    }
    const { port } = addr;
    srv.close(() => resolve(port));
  });
});

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
process.env.BETTER_AUTH_BASE_URL = baseUrl;
process.env.BETTER_AUTH_URL = baseUrl;
process.env.SERVER_PUBLIC_URL = baseUrl;
process.env.BETTER_AUTH_JWT_ISSUER = baseUrl;
process.env.BETTER_AUTH_JWT_AUDIENCE = baseUrl;
process.env.BETTER_AUTH_TRUSTED_ORIGINS = 'http://localhost:3000';
process.env.CLIENT_ORIGIN = 'http://localhost:3000';

const { default: app } = await import('../../../app.ts');

let server: import('http').Server;
let mongoAvailable = false;
let skipReason = '';

const users = () => db.collection<{
  _id: ObjectId;
  name?: string;
  email?: string;
  image?: string | null;
  role?: string;
  status?: string;
  assignedStoreId?: unknown;
}>(process.env.BETTER_AUTH_USER_COLLECTION || 'user');

const signUp = async (body: Record<string, unknown>) => {
  const res = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
    },
    body: JSON.stringify(body),
  });
  const json = await res.json() as any;
  const setCookie = res.headers.get('set-cookie') ?? '';
  return { res, json, setCookie, sessionCookie: setCookie.split(';')[0] };
};

before(async () => {
  try {
    await mongoClient.connect();
    await db.command({ ping: 1 });
    await db.dropDatabase();
    mongoAvailable = true;
  } catch (error) {
    skipReason = `MongoDB not reachable (${error instanceof Error ? error.message : String(error)}).`;
    return;
  }
  server = await new Promise<import('http').Server>((resolve) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
  });
});

beforeEach(async (t) => {
  if (!mongoAvailable) {
    (t as TestContext).skip(skipReason);
    return;
  }
  await db.dropDatabase();
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (mongoAvailable) {
    await db.dropDatabase();
    await mongoClient.close();
  }
});

test('email/password sign-up applies secure cookie attributes, public role allowlist and photoUrl mapping', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const email = `customer-${Date.now()}@test.local`;
  const { res, json, setCookie } = await signUp({
    name: 'Customer One',
    email,
    password: 'Password123',
    photoUrl: 'https://images.greenbasket.test/avatar.png',
    role: 'CUSTOMER',
    status: 'SUSPENDED',
    assignedStoreId: new ObjectId().toHexString(),
  });

  assert.equal(res.status, 200, JSON.stringify(json));
  assert.match(setCookie, /better-auth\.session_token=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Path=\//i);

  const user = await users().findOne({ email });
  assert.ok(user);
  assert.equal(user!.role, 'CUSTOMER');
  assert.equal(user!.status, 'ACTIVE');
  assert.equal(user!.assignedStoreId, null);
  assert.equal(user!.image, 'https://images.greenbasket.test/avatar.png');
});

test('public sign-up allows CUSTOMER and STORE_MANAGER roles and rejects ADMIN', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  for (const role of ['CUSTOMER', 'STORE_MANAGER'] as const) {
    const attempt = await signUp({
      name: `Public ${role}`,
      email: `public-${role.toLowerCase()}-${Date.now()}@test.local`,
      password: 'Password123',
      role,
    });
    assert.equal(attempt.res.status, 200, JSON.stringify(attempt.json));
    const stored = await users().findOne({ email: attempt.json.user.email });
    assert.equal(stored?.role, role);
  }

  const adminAttempt = await signUp({
    name: 'Evil ADMIN',
    email: `evil-admin-${Date.now()}@test.local`,
    password: 'Password123',
    role: 'ADMIN',
  });
  assert.equal(adminAttempt.res.status, 403);
  assert.equal(
    adminAttempt.json?.code ?? adminAttempt.json?.error?.code,
    'INVALID_SIGNUP_ROLE',
  );
  assert.equal(await users().countDocuments({ role: 'ADMIN' }), 0);
});

test('public sign-up enforces password policy (uppercase, lowercase, minimum 6)', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  for (const password of ['lowercase123', 'UPPERCASE123', 'Abc12']) {
    const attempt = await signUp({
      name: 'Weak Password',
      email: `weak-${Date.now()}-${Math.random()}@test.local`,
      password,
      role: 'CUSTOMER',
    });
    assert.equal(attempt.res.status, 400, JSON.stringify(attempt.json));
  }
  assert.equal(await users().countDocuments({}), 0);
});

test('authenticated users cannot escalate their own role via Better Auth update-user', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const email = `self-role-${Date.now()}@test.local`;
  const { res: signUpRes, sessionCookie } = await signUp({
    name: 'Regular Customer',
    email,
    password: 'Password123',
  });
  assert.equal(signUpRes.status, 200, JSON.stringify(signUpRes));

  for (const role of ['ADMIN', 'STORE_MANAGER']) {
    const attempt = await fetch(`${baseUrl}/api/auth/update-user`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
        origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ role }),
    });
    assert.ok(attempt.status >= 400, `${role} self-escalation must be rejected`);
    const stored = await users().findOne({ email });
    assert.equal(stored?.role, 'CUSTOMER');
  }

  // Legitimate profile updates still work.
  const profileRes = await fetch(`${baseUrl}/api/auth/update-user`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: sessionCookie,
      origin: 'http://localhost:3000',
    },
    body: JSON.stringify({ name: 'Updated Customer' }),
  });
  assert.equal(profileRes.status, 200, await profileRes.text());
  const stored = await users().findOne({ email });
  assert.equal(stored?.name, 'Updated Customer');
  assert.equal(stored?.role, 'CUSTOMER');
});

test('Better Auth JWT token verifies via JWKS and grants /users/me profile access', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const email = `jwt-${Date.now()}@test.local`;
  const { res: signUpRes, sessionCookie } = await signUp({
    name: 'JWT User',
    email,
    password: 'Password123',
    role: 'CUSTOMER',
  });
  assert.equal(signUpRes.status, 200);
  assert.ok(sessionCookie);

  const jwksRes = await fetch(`${baseUrl}/api/auth/jwks`);
  assert.equal(jwksRes.status, 200);
  const jwks = await jwksRes.json() as { keys: Array<{ kid: string; alg: string }> };
  assert.ok(jwks.keys.length >= 1);

  const tokenRes = await fetch(`${baseUrl}/api/auth/token`, {
    headers: { cookie: sessionCookie },
  });
  const tokenText = await tokenRes.text();
  assert.equal(tokenRes.status, 200, tokenText);
  const { token } = JSON.parse(tokenText) as { token: string };
  assert.ok(token);

  const [encodedHeader, encodedPayload] = token.split('.');
  const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  assert.equal(header.alg, 'EdDSA');
  assert.ok(jwks.keys.some((k) => k.kid === header.kid));
  assert.equal(payload.iss, baseUrl);
  assert.equal(payload.aud, baseUrl);
  assert.equal(payload.exp - payload.iat, 15 * 60);

  const meRes = await fetch(`${baseUrl}/api/v1/users/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const meText = await meRes.text();
  assert.equal(meRes.status, 200, meText);
  const me = JSON.parse(meText) as any;
  assert.equal(me.success, true);
  assert.equal(me.data.email, email);
  assert.equal(me.data.role, 'CUSTOMER');
  assert.equal(me.data.status, 'ACTIVE');
  assert.ok(typeof me.data.createdAt === 'string');
  assert.ok(typeof me.data.updatedAt === 'string');

  const patchRes = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Updated Name', image: 'https://images.greenbasket.test/new.png' }),
  });
  const patchText = await patchRes.text();
  assert.equal(patchRes.status, 200, patchText);
  const patched = JSON.parse(patchText) as any;
  assert.equal(patched.data.name, 'Updated Name');
  assert.equal(patched.data.image, 'https://images.greenbasket.test/new.png');

  const forbiddenPatch = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'ADMIN' }),
  });
  assert.equal(forbiddenPatch.status, 400);
  assert.equal((await forbiddenPatch.json() as any).error.code, 'VALIDATION_ERROR');

  const stored = await users().findOne({ email });
  assert.equal(stored!.role, 'CUSTOMER');
});

test('inactive account is denied session/token endpoints and previously issued JWT', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const email = `inactive-${Date.now()}@test.local`;
  const { sessionCookie } = await signUp({
    name: 'Inactive User',
    email,
    password: 'Password123',
    role: 'CUSTOMER',
  });
  const tokenRes = await fetch(`${baseUrl}/api/auth/token`, { headers: { cookie: sessionCookie } });
  const { token } = await tokenRes.json() as { token: string };
  assert.ok(token);

  await users().updateOne({ email }, { $set: { status: 'INACTIVE' } });

  const tokenDenied = await fetch(`${baseUrl}/api/auth/token`, { headers: { cookie: sessionCookie } });
  assert.equal(tokenDenied.status, 403);
  assert.equal((await tokenDenied.json() as any).error.code, 'ACCOUNT_INACTIVE');

  const sessionDenied = await fetch(`${baseUrl}/api/auth/get-session`, { headers: { cookie: sessionCookie } });
  assert.equal(sessionDenied.status, 403);
  assert.equal((await sessionDenied.json() as any).error.code, 'ACCOUNT_INACTIVE');

  const apiDenied = await fetch(`${baseUrl}/api/v1/users/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const apiDeniedBody = await apiDenied.text();
  assert.equal(apiDenied.status, 403, apiDeniedBody);
  assert.equal((JSON.parse(apiDeniedBody) as any).error.code, 'ACCOUNT_INACTIVE');
});

test('CORS allows only trusted origins with credentials', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const allowed = await fetch(`${baseUrl}/api/v1/users/me`, {
    headers: { origin: 'http://localhost:3000' },
  });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

  const denied = await fetch(`${baseUrl}/api/v1/users/me`, {
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
});
