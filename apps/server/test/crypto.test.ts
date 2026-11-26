import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretBox, decryptWithPassphrase, encryptWithPassphrase, safeEqual, sha256 } from "../src/lib/crypto.js";

describe("secret box (AES-256-GCM)", () => {
  const box = createSecretBox(randomBytes(32).toString("base64"));

  it("round-trips values and never stores plaintext", () => {
    const secret = "senha-da-câmera!@#";
    const enc = box.encrypt(secret);
    expect(enc).not.toContain(secret);
    expect(enc.startsWith("v1:")).toBe(true);
    expect(box.decrypt(enc)).toBe(secret);
  });

  it("uses a random IV so equal inputs produce different ciphertexts", () => {
    expect(box.encrypt("x")).not.toBe(box.encrypt("x"));
  });

  it("rejects tampered ciphertext", () => {
    const [v, iv, tag, data] = box.encrypt("abc").split(":");
    const flipped = Buffer.from(data!, "base64");
    flipped[0]! ^= 0xff;
    expect(() => box.decrypt([v, iv, tag, flipped.toString("base64")].join(":"))).toThrow();
  });

  it("rejects a different key", () => {
    const other = createSecretBox(randomBytes(32).toString("base64"));
    expect(() => other.decrypt(box.encrypt("abc"))).toThrow();
  });

  it("refuses keys of the wrong size", () => {
    expect(() => createSecretBox(randomBytes(16).toString("base64"))).toThrow();
  });
});

describe("passphrase backups", () => {
  it("round-trips and detects a wrong passphrase", () => {
    const blob = encryptWithPassphrase(Buffer.from('{"ok":true}'), "senha-do-backup-123");
    expect(decryptWithPassphrase(blob, "senha-do-backup-123").toString()).toBe('{"ok":true}');
    expect(() => decryptWithPassphrase(blob, "errada")).toThrow(/incorreta/);
  });

  it("rejects files that are not backups", () => {
    expect(() => decryptWithPassphrase(Buffer.from("qualquer coisa"), "x")).toThrow(/inválido/);
  });
});

describe("helpers", () => {
  it("hashes and compares in constant time", () => {
    expect(sha256("a")).toHaveLength(64);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
