import { env } from "../config/env.js";
import { createSecretBox } from "./crypto.js";

export const secretBox = createSecretBox(env.ENCRYPTION_KEY);

export function decryptOptional(value: string | null | undefined): string | null {
  return value ? secretBox.decrypt(value) : null;
}
