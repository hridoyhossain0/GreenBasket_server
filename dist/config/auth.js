import { betterAuth, APIError } from 'better-auth';
import { mongodbAdapter } from '@better-auth/mongo-adapter';
import { jwt } from 'better-auth/plugins';
import nodemailer from 'nodemailer';
import { mongoClient } from './db.js';
import { BETTER_AUTH_BASE_URL, BETTER_AUTH_JWT_AUDIENCE, BETTER_AUTH_JWT_ISSUER, BETTER_AUTH_TRUSTED_ORIGINS, EMAIL_FROM, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, IS_PRODUCTION, MONGODB_DB_NAME, SMTP_HOST, SMTP_PASSWORD, SMTP_PORT, SMTP_SECURE, SMTP_USER, getBetterAuthSecret, } from './env.js';
export const BETTER_AUTH_USER_COLLECTION = () => process.env.BETTER_AUTH_USER_COLLECTION?.trim() || 'user';
const db = mongoClient.db(MONGODB_DB_NAME());
const smtpTransport = SMTP_HOST()
    ? nodemailer.createTransport({
        host: SMTP_HOST(),
        port: SMTP_PORT(),
        secure: SMTP_SECURE(),
        auth: SMTP_USER()
            ? {
                user: SMTP_USER(),
                pass: SMTP_PASSWORD(),
            }
            : undefined,
    })
    : null;
const sendResetPasswordEmail = async (input) => {
    if (!smtpTransport) {
        if (IS_PRODUCTION()) {
            throw new Error('SMTP_HOST is required to send password reset emails in production.');
        }
        // Local development/test without Mailpit: do not leak reset URLs in production-like mode.
        console.warn(`[auth] Password reset requested for ${input.to}; SMTP_HOST is not configured.`);
        return;
    }
    await smtpTransport.sendMail({
        from: EMAIL_FROM(),
        to: input.to,
        subject: 'Reset your GreenBasket password',
        text: `Reset your GreenBasket password using this link (valid for 1 hour): ${input.url}`,
    });
};
const isAllowedPublicRole = (value) => value === 'CUSTOMER' || value === 'STORE_MANAGER';
const PASSWORD_POLICY_MESSAGE = 'Password must be at least 6 characters long and contain at least one uppercase and one lowercase letter.';
const assertPasswordPolicy = (value) => {
    if (typeof value !== 'string') {
        throw new APIError('BAD_REQUEST', { code: 'VALIDATION_ERROR', message: PASSWORD_POLICY_MESSAGE });
    }
    if (value.length < 6 || !/[A-Z]/.test(value) || !/[a-z]/.test(value)) {
        throw new APIError('BAD_REQUEST', { code: 'VALIDATION_ERROR', message: PASSWORD_POLICY_MESSAGE });
    }
};
const normalizePhotoUrl = (value) => {
    if (value === undefined || value === null || value === '')
        return undefined;
    if (typeof value !== 'string') {
        throw new APIError('BAD_REQUEST', { code: 'VALIDATION_ERROR', message: 'photoUrl must be a URL.' });
    }
    const trimmed = value.trim();
    if (!trimmed)
        return undefined;
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        throw new APIError('BAD_REQUEST', { code: 'VALIDATION_ERROR', message: 'photoUrl must be a valid URL.' });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new APIError('BAD_REQUEST', { code: 'VALIDATION_ERROR', message: 'photoUrl must be an http(s) URL.' });
    }
    return trimmed;
};
const isOAuthCallbackContext = (context) => {
    const path = String(context?.path ?? '');
    return /\/callback\//.test(path) || /\/oauth2\/callback\//.test(path);
};
export const auth = betterAuth({
    appName: 'GreenBasket',
    baseURL: BETTER_AUTH_BASE_URL(),
    basePath: '/api/auth',
    secret: getBetterAuthSecret(),
    trustedOrigins: BETTER_AUTH_TRUSTED_ORIGINS(),
    // Better Auth applies stricter special rules to sign-in/sign-up and password-reset paths.
    rateLimit: {
        enabled: IS_PRODUCTION(),
    },
    database: mongodbAdapter(db, {
        client: mongoClient,
    }),
    emailAndPassword: {
        enabled: true,
        disableSignUp: false,
        requireEmailVerification: false,
        minPasswordLength: 6,
        maxPasswordLength: 128,
        autoSignIn: true,
        resetPasswordTokenExpiresIn: 60 * 60,
        sendResetPassword: async ({ user, url }) => {
            await sendResetPasswordEmail({ to: user.email, url });
        },
    },
    emailVerification: {
        sendOnSignUp: false,
        sendOnSignIn: false,
    },
    socialProviders: GOOGLE_CLIENT_ID() && GOOGLE_CLIENT_SECRET()
        ? {
            google: {
                clientId: GOOGLE_CLIENT_ID(),
                clientSecret: GOOGLE_CLIENT_SECRET(),
            },
        }
        : {},
    session: {
        expiresIn: 60 * 60 * 24 * 7,
        updateAge: 60 * 60 * 24,
        cookieCache: {
            enabled: false,
        },
    },
    advanced: {
        defaultCookieAttributes: {
            httpOnly: true,
            sameSite: 'lax',
            secure: IS_PRODUCTION(),
            path: '/',
        },
    },
    user: {
        modelName: BETTER_AUTH_USER_COLLECTION(),
        additionalFields: {
            role: {
                type: 'string',
                required: true,
                defaultValue: 'CUSTOMER',
                // Prevent Better Auth's update-user / sign-up input parser from accepting client-supplied roles.
                input: false,
            },
            status: {
                type: 'string',
                required: true,
                defaultValue: 'ACTIVE',
                input: false,
            },
            assignedStoreId: {
                type: 'string',
                required: false,
                defaultValue: null,
                input: false,
            },
        },
    },
    databaseHooks: {
        user: {
            create: {
                before: async (user, context) => {
                    const photoUrl = context?.body?.photoUrl;
                    const image = normalizePhotoUrl(photoUrl) ?? (typeof user.image === 'string' ? user.image : undefined);
                    const base = {
                        ...user,
                        status: 'ACTIVE',
                        assignedStoreId: null,
                        ...(image !== undefined ? { image } : {}),
                    };
                    // Google OAuth sign-up/sign-in creates CUSTOMER only and cannot self-select privileged roles.
                    if (isOAuthCallbackContext(context)) {
                        return { data: { ...base, role: 'CUSTOMER' } };
                    }
                    const rawBody = context?.body;
                    assertPasswordPolicy(rawBody?.password);
                    // role.input = false strips role from the parsed user object, so inspect the raw signup body.
                    // Public registration may request CUSTOMER or STORE_MANAGER only; ADMIN is never public.
                    const requestedRole = rawBody?.role ?? user.role;
                    if (requestedRole !== undefined && !isAllowedPublicRole(requestedRole)) {
                        throw new APIError('FORBIDDEN', {
                            code: 'INVALID_SIGNUP_ROLE',
                            message: 'Public registration may only request CUSTOMER or STORE_MANAGER.',
                        });
                    }
                    return {
                        data: {
                            ...base,
                            role: requestedRole === 'STORE_MANAGER' ? 'STORE_MANAGER' : 'CUSTOMER',
                        },
                    };
                },
            },
        },
        session: {
            create: {
                before: async (session, context) => {
                    const user = await context?.context.internalAdapter.findUserById(session.userId);
                    if (!user || user.status !== 'ACTIVE') {
                        throw new APIError('FORBIDDEN', {
                            code: 'ACCOUNT_INACTIVE',
                            message: 'This account is inactive.',
                        });
                    }
                },
            },
        },
    },
    plugins: [
        jwt({
            jwt: {
                issuer: BETTER_AUTH_JWT_ISSUER(),
                audience: BETTER_AUTH_JWT_AUDIENCE(),
                expirationTime: '15m',
                definePayload: ({ user }) => ({
                    sub: user.id,
                    role: user.role,
                    status: user.status,
                    assignedStoreId: user.assignedStoreId ?? null,
                }),
            },
        }),
    ],
});
