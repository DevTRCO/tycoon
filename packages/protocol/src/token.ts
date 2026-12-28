/**
 * Small HMAC-signed tokens ("payload.signature", both base64url) built on Web Crypto,
 * so the same code runs in Node, in the browser-less Next.js server and in Workers.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string) {
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 16) throw new Error('Token secret must be at least 16 characters');
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

/** What a token may be used for. A token of one kind is never accepted as another. */
export type TokenType = 'session' | 'ticket' | 'match';

export async function signToken(payload: object, secret: string, typ: TokenType): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify({ ...payload, typ })));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/**
 * Returns the payload if the signature is valid, the token is of kind `typ` and, when the payload carries
 * `exp` (epoch seconds), it has not expired. Otherwise null.
 */
export async function verifyToken<T extends object>(
  token: string | null | undefined,
  secret: string,
  typ: TokenType,
  now: number = Date.now(),
): Promise<T | null> {
  if (!token || token.length > 2000) return null;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined) return null;
  const signatureBytes = fromBase64Url(signature);
  const bodyBytes = fromBase64Url(body);
  if (!signatureBytes || !bodyBytes) return null;
  const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), signatureBytes, encoder.encode(body));
  if (!valid) return null;
  try {
    const payload = JSON.parse(decoder.decode(bodyBytes)) as T & { exp?: unknown; typ?: unknown };
    if (typeof payload !== 'object' || payload === null) return null;
    if (payload.typ !== typ) return null;
    if ('exp' in payload && (typeof payload.exp !== 'number' || payload.exp * 1000 < now)) return null;
    return payload;
  } catch {
    return null;
  }
}
