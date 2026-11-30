import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSecret, generate, NobleCryptoPlugin, ScureBase32Plugin } from "otplib";

const db = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    createMany: vi.fn(),
    delete: vi.fn(),
  });
  return {
    user: model(),
    profile: model(),
    loginSession: model(),
    playerPenalty: model(),
    auditLog: model(),
    siteSetting: model(),
    featureFlag: model(),
    wallet: model(),
    appVersionConfig: model(),
    kycRequest: model(),
    $transaction: vi.fn(),
  };
});

const identity = vi.hoisted(() => ({
  user: { id: "user-1", role: "USER", customRoleId: null as string | null, email: "user@test.invalid" },
}));

vi.mock("@gaming-hub/db", async (original) => ({
  ...(await original<typeof import("@gaming-hub/db")>()),
  prisma: db,
}));
vi.mock("../../auth/supabase", () => ({
  verifyAccessToken: vi.fn(async () => ({ sub: identity.user.id, email: identity.user.email, emailVerified: true })),
}));
vi.mock("../../services/users", () => ({
  ensureUser: vi.fn(async () => identity.user),
  getAuthenticatedUserData: vi.fn(),
}));
vi.mock("../../services/audit", () => ({ auditFromRequest: vi.fn(), audit: vi.fn() }));

import { buildApp } from "../../app";
import { env } from "../../env";
import { isValidInternalApiKey } from "../../lib/internalAuth";
import { hashToken } from "../sessions";
import { RateLimitService } from "../rateLimitService";
import { resetSettingsCache } from "../settings";

describe("Security hardening unit regression tests", () => {
  const headers = { authorization: "Bearer valid-token" };
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    vi.resetAllMocks();
    resetSettingsCache();
    Object.assign(identity.user, { id: "user-1", role: "USER", customRoleId: null, email: "user@test.invalid" });
    db.$transaction.mockImplementation((fn: any) => (typeof fn === "function" ? fn(db) : Promise.all(fn)));
    db.user.update.mockResolvedValue(identity.user);
    db.playerPenalty.findFirst.mockResolvedValue(null);
    db.siteSetting.findMany.mockResolvedValue([]);
    db.featureFlag.findMany.mockResolvedValue([]);
    db.auditLog.count.mockResolvedValue(0);
    db.wallet.findUnique.mockResolvedValue({ userId: "user-1", balance: 1000, isFrozen: false });
    db.loginSession.findUnique.mockResolvedValue({
      id: "sess-1",
      userId: "user-1",
      tokenHash: hashToken("valid-token"),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      mfaVerifiedAt: new Date(),
    });
    db.loginSession.updateMany.mockResolvedValue({ count: 1 });
    db.profile.findUnique.mockResolvedValue({ twoFactorEnabled: false, twoFactorSecret: null });
    app = buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it("verifies INTERNAL_API_KEY in constant time and rejects invalid shapes", () => {
    expect(isValidInternalApiKey(env.INTERNAL_API_KEY)).toBe(true);
    expect(isValidInternalApiKey("")).toBe(false);
    expect(isValidInternalApiKey(undefined)).toBe(false);
    expect(isValidInternalApiKey(null)).toBe(false);
    expect(isValidInternalApiKey([env.INTERNAL_API_KEY])).toBe(false);
    expect(isValidInternalApiKey(env.INTERNAL_API_KEY.slice(0, -1))).toBe(false);
    expect(isValidInternalApiKey(`${env.INTERNAL_API_KEY}x`)).toBe(false);
  });

  it("rate-limits unauthenticated /internal/* calls while allow-listing valid internal keys", async () => {
    const previousMax = env.RATE_LIMIT_MAX;
    env.RATE_LIMIT_MAX = 2;
    const limitedApp = buildApp();
    try {
      const r1 = await limitedApp.inject({ method: "POST", url: "/internal/wallet/check-balance", payload: {} });
      const r2 = await limitedApp.inject({ method: "POST", url: "/internal/wallet/check-balance", payload: {} });
      const r3 = await limitedApp.inject({ method: "POST", url: "/internal/wallet/check-balance", payload: {} });
      expect(r1.statusCode).toBe(401);
      expect(r2.statusCode).toBe(401);
      expect(r3.statusCode).toBe(429);

      const valid = await Promise.all(
        [1, 2, 3, 4].map(() =>
          limitedApp.inject({
            method: "POST",
            url: "/internal/wallet/check-balance",
            headers: { "x-internal-key": env.INTERNAL_API_KEY },
            payload: { userId: "user-1", entryFee: 10 },
          }),
        ),
      );
      for (const res of valid) {
        expect(res.statusCode).toBe(200);
      }
    } finally {
      await limitedApp.close();
      env.RATE_LIMIT_MAX = previousMax;
    }
  });

  it("enforces shared lockout on /api/security/2fa/verify", async () => {
    const secret = generateSecret();
    db.profile.findUnique.mockResolvedValue({
      twoFactorEnabled: false,
      twoFactorSecret: secret,
      twoFactorSecretEncrypted: null,
      twoFactorSecretKeyVersion: null,
    });
    const spy = vi
      .spyOn(RateLimitService, "checkSharedRateLimit")
      .mockResolvedValueOnce({ allowed: false, remaining: 0, total: 5, resetTime: Date.now() + 600_000, retryAfterSeconds: 600 });

    const res = await app.inject({
      method: "POST",
      url: "/api/security/2fa/verify",
      headers,
      payload: { token: "123456" },
    });
    expect(spy).toHaveBeenCalledWith("user-1", "TWO_FA", expect.objectContaining({ maxRequests: 5 }));
    expect(res.statusCode).toBe(429);
  });

  it("requires fresh MFA and enforces lockout on /api/security/2fa/disable", async () => {
    const secret = generateSecret();
    db.profile.findUnique.mockResolvedValue({
      twoFactorEnabled: true,
      twoFactorSecret: secret,
      twoFactorSecretEncrypted: null,
      twoFactorSecretKeyVersion: null,
    });
    db.loginSession.findUnique.mockResolvedValue({
      id: "sess-1",
      userId: "user-1",
      tokenHash: hashToken("valid-token"),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      mfaVerifiedAt: new Date(Date.now() - 30 * 60_000),
    });

    const validTotp = await generate({
      secret,
      crypto: new NobleCryptoPlugin(),
      base32: new ScureBase32Plugin(),
    });

    const staleRes = await app.inject({
      method: "POST",
      url: "/api/security/2fa/disable",
      headers,
      payload: { token: validTotp },
    });
    expect(staleRes.statusCode).toBe(403);
    expect(staleRes.json().error.code).toBe("MFA_REQUIRED");

    // With fresh MFA, verify lockout check runs and valid TOTP disables 2FA
    db.loginSession.findUnique.mockResolvedValue({
      id: "sess-1",
      userId: "user-1",
      tokenHash: hashToken("valid-token"),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      mfaVerifiedAt: new Date(),
    });
    const spy = vi
      .spyOn(RateLimitService, "checkSharedRateLimit")
      .mockResolvedValueOnce({ allowed: true, remaining: 4, total: 5, resetTime: Date.now() + 900_000, retryAfterSeconds: 0 });
    db.profile.update.mockResolvedValue({});

    const freshRes = await app.inject({
      method: "POST",
      url: "/api/security/2fa/disable",
      headers,
      payload: { token: validTotp },
    });
    expect(spy).toHaveBeenCalledWith("user-1", "TWO_FA", expect.objectContaining({ maxRequests: 5 }));
    expect(freshRes.statusCode).toBe(200);
  });

  it("enforces requireMfa on every state-changing /api/admin/* route", () => {
    const routesDir = new URL("../../routes/", import.meta.url);
    const files = fs.readdirSync(routesDir).filter((f) => f.endsWith(".ts"));
    let checked = 0;
    for (const file of files) {
      const source = fs.readFileSync(new URL(file, routesDir), "utf8");
      const lines = source.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(/app\.(post|put|patch|delete)\(\s*["'`]([^"'`]*\/admin\/[^"'`]*)["'`]/);
        if (!match) continue;
        const block = lines.slice(i, i + 6).join(" ");
        expect(block, `${file}:${i + 1} ${match[1].toUpperCase()} ${match[2]}`).toContain("requireMfa");
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(70);
  });

  it("uses bounded DB count query (not findMany) in /api/auth/session lockout check", async () => {
    db.auditLog.count.mockResolvedValueOnce(15);
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/session",
      payload: { token: "header.payload.signature-long-enough-for-auth-session-schema" },
    });
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe("ACCOUNT_LOCKED");
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
    expect(db.auditLog.count).toHaveBeenCalledOnce();
  });
});
