export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Principle II: foreign and missing ids are indistinguishable. */
export class NotFoundError extends HttpError {
  constructor(what = "Not found") {
    super(404, "not_found", what);
  }
}

export const badRequest = (code: string, message: string, extra?: Record<string, unknown>) =>
  new HttpError(400, code, message, extra);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Malformed ids are treated exactly like missing ones. */
export function idParam(raw: unknown): string {
  const id = String(raw);
  if (!UUID.test(id)) throw new NotFoundError();
  return id;
}
