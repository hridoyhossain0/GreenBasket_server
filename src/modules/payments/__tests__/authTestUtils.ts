import { createServer, type Server } from 'node:http';
import { generateKeyPair, exportJWK, SignJWT, type JSONWebKeySet } from 'jose';

type Role = 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN';
type Status = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';

export interface TestAuthContext {
  issuer: string;
  audience: string;
  jwksServer: Server;
  jwksUrl: string;
  close: () => Promise<void>;
  addKey: (kid: string) => Promise<void>;
  signAccessToken: (input: {
    sub: string;
    role?: Role;
    status?: Status;
    assignedStoreId?: string | null;
    expiresInSeconds?: number;
    issuer?: string;
    audience?: string;
    kid?: string;
  }) => Promise<string>;
}

export const startTestJwks = async (): Promise<TestAuthContext> => {
  const keys = new Map<string, Awaited<ReturnType<typeof generateKeyPair>>['privateKey']>();
  const jwks: JSONWebKeySet = { keys: [] };

  const addKey = async (kid: string) => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA', { extractable: true });
    const publicJwk = await exportJWK(publicKey);
    jwks.keys = [...jwks.keys.filter((k) => k.kid !== kid), { ...publicJwk, kid, alg: 'EdDSA', use: 'sig' }];
    keys.set(kid, privateKey);
  };

  await addKey('test-key-1');

  const server = createServer((req, res) => {
    if (req.url === '/api/auth/jwks') {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(jwks));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to start JWKS test server.');
  }

  const base = `http://127.0.0.1:${address.port}`;
  const issuer = base;
  const audience = base;

  const signAccessToken: TestAuthContext['signAccessToken'] = async (input) => {
    const kid = input.kid ?? 'test-key-1';
    const privateKey = keys.get(kid);
    if (!privateKey) throw new Error(`Unknown test signing key: ${kid}`);

    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      role: input.role ?? 'CUSTOMER',
      status: input.status ?? 'ACTIVE',
      assignedStoreId: input.assignedStoreId ?? null,
    })
      .setProtectedHeader({ alg: 'EdDSA', kid })
      .setSubject(input.sub)
      .setIssuer(input.issuer ?? issuer)
      .setAudience(input.audience ?? audience)
      .setIssuedAt(now)
      .setExpirationTime(now + (input.expiresInSeconds ?? 15 * 60))
      .sign(privateKey);
  };

  return {
    issuer,
    audience,
    jwksServer: server,
    jwksUrl: `${base}/api/auth/jwks`,
    addKey,
    signAccessToken,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
};

export const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` });
