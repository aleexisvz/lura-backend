import bcrypt from "bcrypt";
import type { FastifyInstance } from "fastify";
import type { Role } from "@prisma/client";
import { AuthRepository } from "./auth.repository.js";
import type { AuthResponseDTO, LoginDTO, RegisterDTO } from "./auth.types.js";
import { conflict, forbidden, notFound, unauthorized } from "../../shared/errors/error-factory.js";
import { env } from "../../config/env.js";

const nowInSeconds = () => Math.floor(Date.now() / 1000);

export class AuthService {
  constructor(
    private readonly repo: AuthRepository,
    // The Fastify instance is injected to access app.jwt.sign, which requires
    // the JWT secret configured in plugins.ts via @fastify/jwt.
    private readonly app: FastifyInstance
  ) {}

  async register(dto: RegisterDTO): Promise<AuthResponseDTO> {
    if (!env.REGISTRATION_ENABLED) {
      throw forbidden("REGISTRATION_DISABLED", "Registration is closed");
    }

    // Normalize the email so "User@Example.COM" and "user@example.com" are
    // treated as the same account. The trim removes accidental whitespace.
    const email = dto.email.trim().toLowerCase();

    const existing = await this.repo.findUserByEmail(email);
    if (existing) {
      throw conflict("EMAIL_ALREADY_IN_USE", "Email already in use");
    }

    const username = dto.username.trim().toLowerCase();
    const existingUsername = await this.repo.findUserByUsername(username);
    if (existingUsername) {
      throw conflict("USERNAME_ALREADY_IN_USE", "Username already in use");
    }

    // Salt rounds = 10 is the bcrypt default and a good balance between
    // security and performance (~100ms on modern hardware).
    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.repo.createUser(email, username, passwordHash);

    return { token: this.signToken(user, nowInSeconds()), user };
  }

  async login(dto: LoginDTO): Promise<AuthResponseDTO> {
    const email = dto.email.trim().toLowerCase();

    const user = await this.repo.findUserByEmail(email);
    if (!user) {
      // Return the same error code for "user not found" and "wrong password"
      // to prevent user enumeration (attackers can't tell which one failed).
      throw unauthorized("INVALID_CREDENTIALS", "Invalid credentials");
    }

    const ok = await bcrypt.compare(dto.password, user.password);
    if (!ok) {
      throw unauthorized("INVALID_CREDENTIALS", "Invalid credentials");
    }

    const token = this.signToken(user, nowInSeconds());

    // The password field is intentionally omitted from the response —
    // only the public user shape is returned.
    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
      },
    };
  }

  // Trades a still valid token for a new one, so a session in use outlives the token lifetime.
  // The user is read again, so a deleted account or a changed role takes effect here.
  async refresh(userId: string, authTime: number): Promise<AuthResponseDTO> {
    if (nowInSeconds() - authTime >= env.SESSION_MAX_AGE_SECONDS) {
      throw unauthorized("SESSION_EXPIRED", "Session expired, log in again");
    }

    const user = await this.repo.findSessionUserById(userId);
    if (!user) {
      throw unauthorized("INVALID_TOKEN", "Invalid token");
    }

    return { token: this.signToken(user, authTime), user };
  }

  // JWT payload: { email, role, authTime } are custom claims; sub (subject) = userId
  // follows the JWT standard and is used to identify the user on each request.
  private signToken(user: { id: string; email: string; role: Role }, authTime: number) {
    return this.app.jwt.sign(
      { email: user.email, role: user.role, authTime },
      { sub: user.id, expiresIn: env.JWT_EXPIRES_IN }
    );
  }

  async promoteToAdmin(email: string) {
    if (env.NODE_ENV === "production") {
      throw forbidden("ADMIN_ONLY", "Not available in production");
    }

    const existing = await this.repo.findUserByEmail(email.trim().toLowerCase());
    if (!existing) {
      throw notFound("USER_NOT_FOUND", "User not found");
    }

    return this.repo.promoteUserToAdmin(email.trim().toLowerCase());
  }
}
