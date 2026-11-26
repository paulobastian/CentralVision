import { ZodError, type ZodObject, type ZodRawShape, type ZodType, type z } from "zod";

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, "BAD_REQUEST", message, details);
export const unauthorized = (message = "Autenticação necessária") => new AppError(401, "UNAUTHORIZED", message);
export const forbidden = (message = "Você não tem permissão para esta ação") => new AppError(403, "FORBIDDEN", message);
export const notFound = (message = "Recurso não encontrado") => new AppError(404, "NOT_FOUND", message);
export const conflict = (message: string) => new AppError(409, "CONFLICT", message);

export function parse<T extends ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw validationError(result.error);
  return result.data;
}

/**
 * Validates a partial update. Zod applies `.default()` values even to omitted keys of a partial schema,
 * which would silently overwrite stored values; only keys present in the request body are kept.
 */
export function parsePartial<S extends ZodRawShape>(schema: ZodObject<S>, data: unknown): Partial<z.infer<ZodObject<S>>> {
  const parsed = parse(schema.partial(), data ?? {}) as Record<string, unknown>;
  const provided = data && typeof data === "object" ? new Set(Object.keys(data)) : new Set<string>();
  return Object.fromEntries(Object.entries(parsed).filter(([key]) => provided.has(key))) as Partial<z.infer<ZodObject<S>>>;
}

export function validationError(error: ZodError) {
  const fields = error.issues.map((i) => ({ field: i.path.join("."), message: i.message }));
  const first = fields[0];
  const message = first ? `Dados inválidos: ${first.field ? `${first.field} — ` : ""}${first.message}` : "Dados inválidos";
  return new AppError(400, "VALIDATION_ERROR", message, fields);
}

export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}
