import type { IncomingMessage } from 'node:http';

export const FORM_BYTES = 64 * 1024;

/** An error whose message is meant for the person using the app. */
export class Refusal extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > limit) throw new Refusal('That is too large.', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Letters that are invisible or change the text direction could make one name pass for another. */
export function cleanName(value: string, what = 'the login'): string {
  const name = value.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 40) throw new Refusal(`Give ${what} a name of up to 40 letters.`);
  return name;
}
