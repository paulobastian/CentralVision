import { describe, expect, it } from "vitest";
import { hashPassword, passwordPolicyError, verifyPassword } from "../src/modules/auth/password.js";
import { signAccessToken, signStreamToken, verifyAccessToken, verifyStreamToken } from "../src/modules/auth/tokens.js";
import { base32Decode, base32Encode, generateTotpSecret, totpCode, verifyTotp } from "../src/modules/auth/totp.js";

describe("password hashing (argon2id)", () => {
  it("verifies the right password only", async () => {
    const hash = await hashPassword("SenhaForte2026");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "SenhaForte2026")).toBe(true);
    expect(await verifyPassword(hash, "senhaforte2026")).toBe(false);
  });

  it("returns false for malformed hashes instead of throwing", async () => {
    expect(await verifyPassword("not-a-hash", "x")).toBe(false);
  });
});

describe("password policy", () => {
  it.each([
    ["curta1", "pelo menos 10"],
    ["somenteletras", "letras e números"],
    ["1234567890", "letras e números"],
    ["joaosilva2026", "nome de usuário"],
  ])("rejects %s", (pw, message) => {
    expect(passwordPolicyError(pw, "joaosilva")).toContain(message);
  });

  it("accepts a strong password", () => {
    expect(passwordPolicyError("Monitor2026Seguro", "admin")).toBeNull();
  });
});

describe("TOTP (RFC 6238)", () => {
  it("matches the RFC 6238 SHA-1 test vector", () => {
    // Secret "12345678901234567890" at T=59s → 94287082 (8 digits); 6-digit truncation → 287082.
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(totpCode(secret, 59_000)).toBe("287082");
    expect(totpCode(secret, 1_111_111_109_000)).toBe("081804");
  });

  it("round-trips base32", () => {
    const buf = Buffer.from([0, 1, 2, 250, 255, 128]);
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
  });

  it("accepts adjacent windows and rejects stale codes", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    expect(verifyTotp(secret, totpCode(secret, now - 30_000), now)).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, now - 120_000), now)).toBe(false);
    expect(verifyTotp(secret, "abc123", now)).toBe(false);
  });
});

describe("JWT separation", () => {
  it("access and stream tokens are not interchangeable", async () => {
    const access = await signAccessToken({ sub: "u1", role: "admin", fam: "f1", mcp: false });
    const stream = await signStreamToken({ sub: "u1", cam: "c1", act: "read" });
    expect((await verifyAccessToken(access)).role).toBe("admin");
    expect((await verifyStreamToken(stream)).cam).toBe("c1");
    await expect(verifyAccessToken(stream)).rejects.toThrow();
    await expect(verifyStreamToken(access)).rejects.toThrow();
  });

  it("rejects expired stream tokens", async () => {
    const token = await signStreamToken({ sub: "u1", cam: "c1", act: "read" }, -10);
    await expect(verifyStreamToken(token)).rejects.toThrow();
  });
});
