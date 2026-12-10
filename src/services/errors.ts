import type { ApiError, ErrorCode, JsonValue } from "../models/index.js";

export class TimetableError extends Error implements ApiError {
  readonly code: ErrorCode;
  readonly details: Record<string, JsonValue>;

  constructor(code: ErrorCode, message: string, details: Record<string, JsonValue> = {}) {
    super(message);
    this.name = "TimetableError";
    this.code = code;
    this.details = details;
  }
}

export function fail(code: ErrorCode, message: string, details: Record<string, JsonValue> = {}): never {
  throw new TimetableError(code, message, details);
}

export function errorStatus(code: ErrorCode): number {
  switch (code) {
    case "BAD_REQUEST": return 400;
    case "SESSION_REQUIRED": return 401;
    case "ORIGIN_NOT_ALLOWED": return 403;
    case "TERM_NOT_FOUND": case "COURSE_NOT_FOUND": case "SECTION_NOT_FOUND":
    case "SCHEDULE_NOT_FOUND": case "ITEM_NOT_FOUND": case "SCHEDULE_ITEM_NOT_FOUND": return 404;
    case "SECTION_ALREADY_ADDED": case "DUPLICATE_SECTION": case "VERSION_CONFLICT": return 409;
    case "VALIDATION_ERROR": case "TERM_MISMATCH": return 422;
    case "CATALOG_UNAVAILABLE": return 503;
    default: return 500;
  }
}
