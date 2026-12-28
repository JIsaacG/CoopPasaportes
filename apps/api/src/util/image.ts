/** Firmas binarias (magic bytes) de los formatos admitidos. */
const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  'application/pdf': (b) => b.toString('latin1', 0, 5) === '%PDF-'};

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Decodifica un data URL base64 y comprueba que los bytes correspondan al tipo declarado (uno de `allowed`). */
function decodeDataUrl(dataUrl: string, allowed: string[]): { contentType: string; bytes: Buffer } | null {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m || !allowed.includes(m[1] as string)) return null;
  const contentType = m[1] as string;
  const bytes = Buffer.from(m[2] as string, 'base64');
  return SIGNATURES[contentType]?.(bytes) ? { contentType, bytes } : null;
}

/** Imagen JPG/PNG/WEBP (expediente del afiliado). Devuelve null si el contenido no es la imagen declarada. */
export function decodeImageDataUrl(dataUrl: string): { contentType: string; bytes: Buffer } | null {
  return decodeDataUrl(dataUrl, IMAGE_TYPES);
}

/** Comprobante de pago: imagen JPG/PNG/WEBP o PDF. Devuelve null si el contenido no es el archivo declarado. */
export function decodeProofDataUrl(dataUrl: string): { contentType: string; bytes: Buffer } | null {
  return decodeDataUrl(dataUrl, [...IMAGE_TYPES, 'application/pdf']);
}
