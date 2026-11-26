#!/usr/bin/env node
// Creates .env from .env.example replacing every placeholder with a strong random secret.
// Runs with plain Node (or inside a node container), no dependencies.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputArg = process.argv.find((a) => a.startsWith("--output="));
const envPath = outputArg ? path.resolve(outputArg.slice("--output=".length)) : path.join(root, ".env");
const examplePath = path.join(root, ".env.example");

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, "").split("=");
    return [k, v.join("=") || "true"];
  }),
);

if (existsSync(envPath) && args.force !== "true") {
  console.log(".env já existe — mantido sem alterações (use --force para recriar).");
  process.exit(0);
}

const alnum = (n) => randomBytes(n * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n);

function guessLanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family === "IPv4" && !i.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) return i.address;
    }
  }
  return "localhost";
}

const host = args.host ?? process.env.PUBLIC_HOST ?? guessLanIp();
const adminPassword = `Cv${alnum(14)}7`;
const values = {
  PUBLIC_URL: `https://${host}${args.httpsPort && args.httpsPort !== "443" ? `:${args.httpsPort}` : ""}`,
  PUBLIC_HOST: host,
  POSTGRES_PASSWORD: alnum(32),
  REDIS_PASSWORD: alnum(32),
  JWT_SECRET: randomBytes(48).toString("base64url"),
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  MEDIAMTX_INTERNAL_PASSWORD: alnum(32),
  INITIAL_ADMIN_PASSWORD: adminPassword,
  ...(args.httpsPort ? { HTTPS_PORT: args.httpsPort } : {}),
  ...(args.httpPort ? { HTTP_PORT: args.httpPort } : {}),
};

const output = readFileSync(examplePath, "utf8")
  .split(/\r?\n/)
  .map((line) => {
    const m = /^([A-Z0-9_]+)=/.exec(line);
    return m && m[1] in values ? `${m[1]}=${values[m[1]]}` : line;
  })
  .join("\n");

writeFileSync(envPath, output, { mode: 0o600 });
console.log(`.env criado com segredos aleatórios (host: ${host}).`);
console.log("");
console.log("  Primeiro acesso:");
console.log(`    Endereço: https://${host}${args.httpsPort && args.httpsPort !== "443" ? `:${args.httpsPort}` : ""}`);
console.log("    Usuário:  admin");
console.log(`    Senha:    ${adminPassword}   (troca obrigatória no primeiro login)`);
console.log("");
console.log("  IMPORTANTE: faça uma cópia segura do .env — a ENCRYPTION_KEY é necessária para ler as senhas das câmeras.");
