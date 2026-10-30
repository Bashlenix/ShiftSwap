import { z } from 'zod';

const flag = z.enum(['true', 'false']);
const port = z.coerce.number().int().min(1).max(65_535);
const postgresUrl = z
  .string()
  .refine(
    (v) => /^postgres(ql)?:$/.test(URL.parse(v)?.protocol ?? ''),
    'must be a postgresql:// URL',
  );
// A trailing slash or path would never equal a browser Origin, so the entry would silently not match.
const originList = z
  .string()
  .refine(
    (v) => v.split(',').every((o) => !o.trim() || URL.parse(o.trim())?.origin === o.trim()),
    'must be comma-separated origins like https://example.com (no path or trailing slash)',
  );

const text = z.string().min(1, 'must not be empty');
/** For vars whose readers already treat an empty value as unset (Compose passes `${X:-}`). */
const emptyMeansUnset = (schema: z.ZodType) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

/**
 * Every env var the API reads. All are optional (each has a default) but must be valid when
 * set; a typo such as SEED_ON_START=yes would otherwise silently mean false. An empty value
 * is invalid unless its reader treats it as unset (`??` would pass `''` straight through).
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).optional(),
  PORT: port.optional(),
  DATABASE_URL: postgresUrl.optional(),
  // Better Auth recommends at least 32 characters; ensureAuthSecret generates 43.
  BETTER_AUTH_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
  AUTH_SECRET_FILE: text.optional(),
  SEED_ON_START: emptyMeansUnset(flag),
  ALLOW_CODESPACE_ORIGINS: emptyMeansUnset(flag),
  TRUSTED_ORIGINS: emptyMeansUnset(originList),
  CODESPACE_NAME: emptyMeansUnset(
    z.string().regex(/^[a-z0-9-]+$/, 'must be lowercase letters, digits and -'),
  ),
  GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: emptyMeansUnset(z.string()),
  MAIL_TRANSPORT: z.enum(['json', 'smtp']).optional(),
  MAIL_FROM: text.optional(),
  SMTP_HOST: text.optional(),
  SMTP_PORT: port.optional(),
  // Test-only (apply-retry.ts txTimeoutMs); an invalid value would silently mean 60 s.
  IMPORT_TX_TIMEOUT_MS: emptyMeansUnset(z.coerce.number().int().min(100).max(600_000)),
});

/**
 * Throws one error listing every invalid env var, so a misconfigured container stops at
 * start-up instead of failing later. The message names the variable and the rule, never
 * the value (it may be a secret).
 */
export function assertValidEnv(env: NodeJS.ProcessEnv): void {
  const result = envSchema.safeParse(env);
  if (result.success) return;
  const problems = result.error.issues.map((i) => `${i.path.join('.')} ${i.message}`);
  throw new Error(`Invalid environment: ${problems.join('; ')}`);
}
