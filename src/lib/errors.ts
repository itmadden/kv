export type ErrorCode =
  | "bad_request"
  | "invalid_key"
  | "invalid_value"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "database_not_found"
  | "conflict"
  | "version_mismatch"
  | "already_exists"
  | "not_a_number"
  | "payload_too_large"
  | "rate_limited"
  | "unavailable"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  invalid_key: 400,
  invalid_value: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  database_not_found: 404,
  conflict: 409,
  version_mismatch: 412,
  already_exists: 412,
  not_a_number: 409,
  payload_too_large: 413,
  rate_limited: 429,
  unavailable: 503,
  internal: 500,
};

export class AppError extends Error {
  readonly status: number;
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS[code];
  }
}

const BRAND = Symbol.for("kv.AppError");
Object.defineProperty(AppError.prototype, BRAND, { value: true });

/**
 * Brand check rather than `instanceof`: long-lived objects (e.g. engines kept
 * on globalThis across dev hot reloads) may hold an older copy of the class.
 */
export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && (e as Record<symbol, unknown>)[BRAND] === true;
}
