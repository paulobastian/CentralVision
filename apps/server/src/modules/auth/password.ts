import argon2 from "argon2";

const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (plain: string) => argon2.hash(plain, OPTIONS);

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

// Fixed dummy hash so that unknown usernames cost the same time as wrong passwords.
let dummyHash: string | undefined;
export async function burnPasswordCheck(plain: string) {
  dummyHash ??= await hashPassword("central-vision-timing-equalizer");
  await verifyPassword(dummyHash, plain);
}

const COMMON = new Set(["123456", "12345678", "123456789", "password", "senha", "admin", "qwerty", "abc123", "111111", "senha123", "admin123"]);

/** Returns a pt-BR message describing why the password is weak, or null when acceptable. */
export function passwordPolicyError(password: string, username?: string): string | null {
  if (password.length < 10) return "A senha deve ter pelo menos 10 caracteres";
  if (password.length > 128) return "A senha deve ter no máximo 128 caracteres";
  if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) return "A senha deve conter letras e números";
  if (COMMON.has(password.toLowerCase())) return "Esta senha é muito comum";
  if (username && password.toLowerCase().includes(username.toLowerCase())) return "A senha não pode conter o nome de usuário";
  return null;
}
