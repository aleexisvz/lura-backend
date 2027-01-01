import { config } from "dotenv";
import { z } from "zod";

// Forzamos a dotenv a sobreescribir las variables del sistema con las del .env solo si no estamos en test
if (process.env.NODE_ENV !== "test") {
  config({ override: true });
} else {
  config();
}

// All environment variables are validated at startup.
// If a required variable is missing or fails its constraint,
// Zod throws immediately and the process does not start.
export const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  // z.coerce.number() converts the raw string "3001" to the number 3001
  // automatically, so PORT can be used directly as a number throughout the app.
  PORT: z.coerce.number().default(3001),

  // How many reverse proxies sit in front of the app. Each one appends an address to
  // X-Forwarded-For, and this tells which entry is the client. Too low and every user shares the
  // proxy's rate limit; too high and a client can fake its address. 0 ignores the header.
  TRUST_PROXY_HOPS: z.coerce.number().int().nonnegative().default(0),

  DATABASE_URL: z.string().min(1),

  // Browser origins allowed to call the API, comma separated. Add the frontend's
  // production URL here when it is deployed.
  CORS_ORIGINS: z.string().default("http://localhost:5173"),

  // Sentry DSN for error tracking. Optional: when empty, errors are only logged.
  SENTRY_DSN: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined)),

  JWT_SECRET: z.string().min(10),
  // Accepts any value understood by the jsonwebtoken "expiresIn" option.
  // Examples: "15m", "1h", "7d".
  JWT_EXPIRES_IN: z.string().default("15m"),
  // How long a session can be kept alive with POST /auth/refresh, counted from login.
  SESSION_MAX_AGE_SECONDS: z.coerce.number().int().positive().default(43200),
  // Whether POST /auth/register accepts new accounts. When unset, it is open everywhere except in
  // production, so a deployment that forgets the variable stays closed.
  REGISTRATION_ENABLED: z.enum(["true", "false"]).optional(),

  // Cloud Storage (R2 / S3)
  S3_ENDPOINT: z.string().url(),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_NAME: z.string().min(1),
  S3_PUBLIC_URL: z.string().url(),

  // Memory for the EPUB cache, in MB. Lower it on a host with little RAM; 0 disables the cache.
  EPUB_CACHE_MAX_MB: z.coerce.number().int().nonnegative().default(200),

  READING_XP_PER_MINUTE: z.coerce.number().int().positive().default(2),
  READING_XP_SESSION_CAP_SECONDS: z.coerce.number().int().positive().default(1800),
  READING_XP_WEEKEND_MULTIPLIER: z.coerce.number().int().positive().default(2),
}).transform((values) => ({
  ...values,
  REGISTRATION_ENABLED: values.REGISTRATION_ENABLED
    ? values.REGISTRATION_ENABLED === "true"
    : values.NODE_ENV !== "production",
}));

export const env = EnvSchema.parse(process.env);
