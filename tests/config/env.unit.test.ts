import { describe, expect, it } from "vitest";
import { EnvSchema } from "../../src/config/env.js";

const required = {
  DATABASE_URL: "postgresql://localhost/lura",
  JWT_SECRET: "a-secret-long-enough",
  S3_ENDPOINT: "https://r2.example",
  S3_ACCESS_KEY: "key",
  S3_SECRET_KEY: "secret",
  S3_BUCKET_NAME: "bucket",
  S3_PUBLIC_URL: "https://cdn.example",
};

describe("EnvSchema", () => {
  it.each([
    ["development", undefined, true],
    ["production", undefined, false],
    ["production", "true", true],
    ["development", "false", false],
  ])("NODE_ENV=%s with REGISTRATION_ENABLED=%s gives %s", (NODE_ENV, REGISTRATION_ENABLED, expected) => {
    const env = EnvSchema.parse({ ...required, NODE_ENV, REGISTRATION_ENABLED });
    expect(env.REGISTRATION_ENABLED).toBe(expected);
  });
});
