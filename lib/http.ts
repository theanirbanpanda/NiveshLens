/** Small JSON routes must not be able to make the server parse huge payloads. */
export const MAX_JSON_BYTES = 100 * 1024;

export class BodyTooLargeError extends Error {
  constructor() {
    super("request_body_too_large");
    this.name = "BodyTooLargeError";
  }
}

export function isBodyTooLarge(err: unknown): boolean {
  return err instanceof BodyTooLargeError;
}

/**
 * Read and parse a JSON request body with a byte ceiling. Throws
 * BodyTooLargeError over the limit and SyntaxError for malformed JSON so each
 * route can keep its existing 400 copy and map 413 separately.
 */
export async function readJsonBody(request: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader !== null) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > maxBytes) throw new BodyTooLargeError();
  }
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new BodyTooLargeError();
  return JSON.parse(text) as unknown;
}
