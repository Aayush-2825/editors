export class ApiHttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** True when `error` is a PostgreSQL foreign-key violation of one of `constraints`. */
export function isForeignKeyViolation(error: unknown, constraints: readonly string[]): boolean {
  // Drizzle wraps the driver error as `cause`.
  const pgError = ((error as { cause?: unknown })?.cause ?? error) as {
    code?: string;
    constraint?: string;
  };
  return pgError?.code === "23503" && constraints.includes(pgError.constraint ?? "");
}
