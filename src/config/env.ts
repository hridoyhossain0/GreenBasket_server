import 'dotenv/config';

const readString = (name: string): string | undefined => {
  const value = process.env[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const readBoolean = (name: string, fallback: boolean): boolean => {
  const value = readString(name);
  if (value === undefined) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(value.toLowerCase())) return true;
  if (['0', 'false', 'no', 'off'].includes(value.toLowerCase())) return false;
  return fallback;
};

const parseOriginList = (value: string | undefined): string[] => {
  if (!value) return [];
  return [...new Set(
    value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((origin) => origin.replace(/\/+$/, '')),
  )];
};

export const NODE_ENV = () => readString('NODE_ENV') ?? 'development';
export const IS_PRODUCTION = () => NODE_ENV() === 'production';
export const IS_TEST = () => NODE_ENV() === 'test';

export const PORT = () => Number(readString('PORT') ?? '5000');
export const MONGODB_URI = () => readString('MONGODB_URI');
export const MONGODB_DB_NAME = () =>
  readString('MONGODB_DB_NAME') ?? readString('MONGODB_DATABASE') ?? 'GreenBasket';

export const CLIENT_ORIGIN = () =>
  readString('CLIENT_ORIGIN') ?? readString('CLIENT_BASE_URL') ?? 'http://localhost:3000';
export const SERVER_PUBLIC_URL = () =>
  readString('SERVER_PUBLIC_URL') ??
  readString('BETTER_AUTH_BASE_URL') ??
  readString('BETTER_AUTH_URL') ??
  'http://localhost:5000';
export const BETTER_AUTH_BASE_URL = () =>
  readString('BETTER_AUTH_BASE_URL') ?? readString('BETTER_AUTH_URL') ?? SERVER_PUBLIC_URL();
export const BETTER_AUTH_SECRET = () => readString('BETTER_AUTH_SECRET');

export const BETTER_AUTH_TRUSTED_ORIGINS = (): string[] => parseOriginList(
  [
    ...parseOriginList(readString('BETTER_AUTH_TRUSTED_ORIGINS')),
    ...parseOriginList(CLIENT_ORIGIN()),
    SERVER_PUBLIC_URL(),
    BETTER_AUTH_BASE_URL(),
  ].join(','),
);

export const GOOGLE_CLIENT_ID = () => readString('GOOGLE_CLIENT_ID');
export const GOOGLE_CLIENT_SECRET = () => readString('GOOGLE_CLIENT_SECRET');

export const SMTP_HOST = () => readString('SMTP_HOST');
export const SMTP_PORT = () => Number(readString('SMTP_PORT') ?? '1025');
export const SMTP_USER = () => readString('SMTP_USER');
export const SMTP_PASSWORD = () => readString('SMTP_PASSWORD');
export const SMTP_SECURE = () => readBoolean('SMTP_SECURE', false);
export const EMAIL_FROM = () => readString('EMAIL_FROM') ?? 'GreenBasket <no-reply@greenbasket.local>';

export const BETTER_AUTH_JWT_ISSUER = () => readString('BETTER_AUTH_JWT_ISSUER') ?? BETTER_AUTH_BASE_URL();
export const BETTER_AUTH_JWT_AUDIENCE = () => readString('BETTER_AUTH_JWT_AUDIENCE') ?? BETTER_AUTH_BASE_URL();
export const BETTER_AUTH_USER_COLLECTION = () => readString('BETTER_AUTH_USER_COLLECTION') ?? 'user';

export const getRequiredEnv = (name: string, value: string | undefined): string => {
  if (!value) {
    throw new Error(`${name} is required.`);
  }
  return value;
};

export const getBetterAuthSecret = (): string => {
  const secret = BETTER_AUTH_SECRET();
  if (secret) {
    if (secret.length < 32 && IS_PRODUCTION()) {
      throw new Error('BETTER_AUTH_SECRET must be at least 32 characters in production.');
    }
    return secret;
  }
  if (IS_TEST()) return 'test-better-auth-secret-please-replace-32-chars';
  throw new Error('BETTER_AUTH_SECRET is required.');
};
