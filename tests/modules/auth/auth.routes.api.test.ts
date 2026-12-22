import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../../src/app.js";
import { env } from "../../../src/config/env.js";
import { prisma } from "../../../src/infrastructure/database/prisma.js";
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

  async function registerUser() {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "session@test.dev", username: "session_user", password: "secret123" },
    });
    return response.json() as { token: string; user: { id: string } };
  }

  const refresh = (token: string) =>
    app.inject({ method: "POST", url: "/auth/refresh", headers: { authorization: `Bearer ${token}` } });

  const getMe = (token: string) =>
    app.inject({ method: "GET", url: "/users/me", headers: { authorization: `Bearer ${token}` } });

  // Moves the clock forward. Only Date is faked, so the database keeps working.
  const passMinutes = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

  describe("POST /auth/refresh", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps a session in use alive past the token lifetime", async () => {
      const { token: loginToken } = await registerUser();
      const { iat, exp } = app.jwt.decode<{ iat: number; exp: number }>(loginToken)!;
      const lifetimeMinutes = (exp - iat) / 60;

      let token = loginToken;
      for (let i = 0; i < 3; i++) {
        passMinutes(lifetimeMinutes * 0.75);
        const response = await refresh(token);
        expect(response.statusCode).toBe(200);
        token = response.json().token;
      }

      expect((await getMe(token)).statusCode).toBe(200);
      expect((await getMe(loginToken)).statusCode).toBe(401);
    });

    it("rejects an expired token", async () => {
      const { token } = await registerUser();
      passMinutes(24 * 60);

      expect((await refresh(token)).json().code).toBe("INVALID_TOKEN");
    });

    it("stops renewing when the maximum session age is reached", async () => {
      const { user } = await registerUser();
      const authTime = Math.floor(Date.now() / 1000) - env.SESSION_MAX_AGE_SECONDS;
      const token = app.jwt.sign({ email: "session@test.dev", role: "USER", authTime }, { sub: user.id, expiresIn: "15m" });

      const response = await refresh(token);

      expect(response.statusCode).toBe(401);
      expect(response.json().code).toBe("SESSION_EXPIRED");
    });

    it("keeps the login time and reads the role again", async () => {
      const { token, user } = await registerUser();
      const before = app.jwt.decode<{ authTime: number }>(token)!;
      await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
      passMinutes(5);

      const response = await refresh(token);

      expect(response.json().user.role).toBe("ADMIN");
      expect(app.jwt.decode(response.json().token)).toEqual(
        expect.objectContaining({ role: "ADMIN", authTime: before.authTime })
      );
    });

    it("rejects a deleted user", async () => {
      const { token, user } = await registerUser();
      await prisma.user.delete({ where: { id: user.id } });

      expect((await refresh(token)).statusCode).toBe(401);
    });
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
