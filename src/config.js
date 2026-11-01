import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  FRONTEND_ORIGINS: z.string().min(1),
  FIREBASE_PROJECT_ID: z.string().min(1),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  FIREBASE_SERVICE_ACCOUNT_BASE64: z.string().optional(),
  JUDGE0_URL: z.url(),
  JUDGE0_API_KEY: z.string().min(1),
  JUDGE0_AUTH_HEADER: z.enum(['X-Auth-Token', 'X-RapidAPI-Key']).default('X-Auth-Token'),
  JUDGE0_API_HOST: z.string().optional(),
  JUDGE0_PYTHON_LANGUAGE_ID: z.coerce.number().int().positive(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(1).default(0),
});

export function readConfig(env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${parsed.error.issues.map((issue) => issue.path.join('.')).join(', ')}`);
  }
  const values = parsed.data;
  if (!!values.GOOGLE_APPLICATION_CREDENTIALS === !!values.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    throw new Error('Configure exactly one Firebase Admin credential source.');
  }
  if (values.JUDGE0_AUTH_HEADER === 'X-RapidAPI-Key' && !values.JUDGE0_API_HOST) {
    throw new Error('JUDGE0_API_HOST is required for RapidAPI.');
  }
  const origins = values.FRONTEND_ORIGINS.split(',').map((origin) => origin.trim());
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) {
      throw new Error('FRONTEND_ORIGINS must contain exact HTTP(S) origins without paths or trailing slashes.');
    }
  }
  if (env.NODE_ENV === 'production' && (new URL(values.JUDGE0_URL).protocol !== 'https:' || origins.some((origin) => !origin.startsWith('https://')))) {
    throw new Error('Production requires HTTPS for Judge0 and frontend origins.');
  }
  return { ...values, origins };
}
