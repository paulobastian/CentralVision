import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "../config/env.js";
import { logger } from "../lib/logger.js";
import * as schema from "./schema.js";

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: Number(process.env.DB_POOL_MAX) || 15,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on("error", (err) => logger.error({ err }, "Erro inesperado no pool do PostgreSQL"));

export const db = drizzle(pool, { schema });
export type Db = typeof db;
