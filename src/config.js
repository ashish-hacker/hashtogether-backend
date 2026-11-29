import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  FRONTEND_ORIGINS: z.string().min(1),
  FIREBASE_PROJECT_ID: z.string().min(1),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  FIREBASE_SERVICE_ACCOUNT_BASE64: z.string().optional(),
  JDOODLE_CLIENT_ID: z.string().trim().min(1),
  JDOODLE_CLIENT_SECRET: z.string().trim().min(1),
  JDOODLE_PYTHON_VERSION_INDEX: z.string().regex(/^\d+$/).default('5'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(1).default(0),
  STUDY_RESEARCHER_UIDS: z.string().default(''),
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
  const origins = values.FRONTEND_ORIGINS.split(',').map((origin) => origin.trim());
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) {
      throw new Error('FRONTEND_ORIGINS must contain exact HTTP(S) origins without paths or trailing slashes.');
    }
  }
  if (env.NODE_ENV === 'production' && origins.some((origin) => !origin.startsWith('https://'))) {
    throw new Error('Production requires HTTPS frontend origins.');
  }
  return { ...values, origins, researcherUids: values.STUDY_RESEARCHER_UIDS.split(',').map((uid) => uid.trim()).filter(Boolean) };
}
