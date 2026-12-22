import type { FastifyInstance } from "fastify";

type TestRole = "USER" | "ADMIN";

export function buildAuthHeader(app: FastifyInstance, role: TestRole = "USER") {
  const token = app.jwt.sign(
    {
      email: `${role.toLowerCase()}@tests.local`,
      role,
      authTime: Math.floor(Date.now() / 1000),
    },
    {
      sub: `${role.toLowerCase()}-test-id`,
      expiresIn: "15m",
    }
  );

  return { authorization: `Bearer ${token}` };
}
