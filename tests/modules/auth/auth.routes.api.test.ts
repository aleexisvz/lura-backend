import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../../src/app.js";
import { resetTestDatabase, disconnectTestDatabase } from "../../helpers/db.js";

describe("Auth routes (api)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  beforeEach(async () => {
    await resetTestDatabase();
  });

  afterAll(async () => {
    await app.close();
    await disconnectTestDatabase();
  });

  it("POST /auth/register should register user", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "user@test.dev",
        username: "user_test",
        password: "secret123",
      },
    });

    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(body.token).toEqual(expect.any(String));
    expect(body.user).toEqual(
      expect.objectContaining({
        email: "user@test.dev",
        username: "user_test",
        role: "USER",
        id: expect.any(String),
      })
    );
  });

  it("POST /auth/register should ignore a requested role", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "intruder@test.dev",
        username: "intruder",
        password: "secret123",
        role: "ADMIN",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().user.role).toBe("USER");
    expect(app.jwt.decode<{ role: string }>(response.json().token)!.role).toBe("USER");
  });

  it("POST /auth/register should validate invalid params", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "not-an-email",
        username: "ab",
        password: "123",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual(
      expect.objectContaining({
        code: "INVALID_PARAMS",
        message: "Invalid params",
      })
    );
  });

  it("POST /auth/login should login registered user", async () => {
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "login@test.dev",
        username: "login_user",
        password: "secret123",
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "login@test.dev",
        password: "secret123",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      token: expect.any(String),
      user: {
        id: expect.any(String),
        email: "login@test.dev",
        username: "login_user",
        role: "USER",
      },
    });
  });

  it("issues tokens that expire after JWT_EXPIRES_IN, and accepts none without an expiry", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "expiry@test.dev", username: "expiry_user", password: "secret123" },
    });
    const { iat, exp } = app.jwt.decode<{ iat: number; exp: number }>(response.json().token)!;
    expect(exp - iat).toBe(15 * 60);

    // Passing options to sign() drops the default lifetime.
    const endless = app.jwt.sign({ email: "expiry@test.dev", role: "USER" }, { sub: "anyone" });
    const rejected = await app.inject({
      method: "GET",
      url: "/users/me",
      headers: { authorization: `Bearer ${endless}` },
    });
    expect(rejected.statusCode).toBe(401);
  });

  it("POST /auth/login should reject invalid credentials", async () => {
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "login@test.dev",
        username: "login_user",
        password: "secret123",
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "login@test.dev",
        password: "wrong-password",
      },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(
      expect.objectContaining({
        code: "INVALID_CREDENTIALS",
        message: "Invalid credentials",
      })
    );
  });

  it("POST /auth/login should validate invalid params", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "missing-email-format",
        password: "123",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual(
      expect.objectContaining({
        code: "INVALID_PARAMS",
      })
    );
  });
});
