import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * Cifrado de datos personales en la aplicación (AES-256-GCM) e índices ciegos (HMAC-SHA256).
 * Formato de cada valor: 0x01 + nonce (12 bytes aleatorios) + texto cifrado + etiqueta (16), el que exige el dominio `cifrado` de la base.
 * El dato adicional autenticado (AAD) ata el valor a su fila y su campo: un texto cifrado copiado a otro socio o a otro campo no descifra.
 * Las claves vienen del entorno del servidor; nunca de la base ni del repositorio (docs/seguridad/BASE_DE_DATOS.md §4).
 */
export interface PiiKeys {
  /** Versión de la clave con que se cifra lo nuevo (columna key_version). */
  version: number;
  /** Claves de cifrado por versión (32 bytes): la vigente y las anteriores que aún hagan falta para leer. */
  keys: Map<number, Buffer>;
  /** Clave del índice ciego (32 bytes), distinta de las de cifrado. Cambiarla obliga a recalcular doc_key y rtn_key. */
  indexKey: Buffer;
}

const FORMAT = 0x01;
const NONCE = 12;
const TAG = 16;
/** Prefijo de los índices ciegos: distingue un HMAC guardado de una clave en claro («DNI:0801…»). */
export const BLIND_PREFIX = 'h1:';

function key32(name: string, b64: string): Buffer {
  const k = Buffer.from(b64, 'base64');
  if (k.length !== 32) throw new Error(`${name} debe ser una clave de 32 bytes en base64`);
  return k;
}

/**
 * PII_KEY (vigente) y PII_KEY_VERSION (por defecto 1); PII_KEY_V<n> para leer lo cifrado con versiones anteriores;
 * PII_INDEX_KEY para los índices ciegos. Devuelve null si no hay ninguna (solo válido sin PostgreSQL).
 */
export function piiKeysFrom(env: NodeJS.ProcessEnv): PiiKeys | null {
  if (!env.PII_KEY && !env.PII_INDEX_KEY) return null;
  if (!env.PII_KEY || !env.PII_INDEX_KEY) throw new Error('PII_KEY y PII_INDEX_KEY deben configurarse juntas');
  const version = Number(env.PII_KEY_VERSION ?? 1);
  if (!Number.isInteger(version) || version < 1 || version > 32767) throw new Error('PII_KEY_VERSION debe ser un entero entre 1 y 32767');
  const keys = new Map<number, Buffer>([[version, key32('PII_KEY', env.PII_KEY)]]);
  for (const [k, v] of Object.entries(env)) {
    const m = /^PII_KEY_V(\d+)$/.exec(k);
    if (m && v && Number(m[1]) !== version) keys.set(Number(m[1]), key32(k, v));
  }
  const indexKey = key32('PII_INDEX_KEY', env.PII_INDEX_KEY);
  if ([...keys.values()].some((x) => x.equals(indexKey))) throw new Error('PII_INDEX_KEY debe ser distinta de las claves de cifrado');
  return { version, keys, indexKey };
}

export class PiiCipher {
  constructor(private readonly k: PiiKeys) {
    if (!k.keys.has(k.version)) throw new Error(`Falta la clave de la versión vigente ${k.version}`);
  }

  get version(): number {
    return this.k.version;
  }

  encrypt(plain: string, aad: string): Buffer {
    const nonce = randomBytes(NONCE);
    const c = createCipheriv('aes-256-gcm', this.k.keys.get(this.k.version)!, nonce);
    c.setAAD(Buffer.from(aad, 'utf8'));
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return Buffer.concat([Buffer.from([FORMAT]), nonce, body, c.getAuthTag()]);
  }

  decrypt(value: Uint8Array, aad: string, version: number): string {
    const buf = Buffer.from(value);
    const key = this.k.keys.get(version);
    if (!key) throw new Error(`No está configurada la clave de datos personales versión ${version} (PII_KEY_V${version})`);
    if (buf.length < 1 + NONCE + 1 + TAG || buf[0] !== FORMAT) throw new Error('Dato cifrado con formato desconocido');
    const d = createDecipheriv('aes-256-gcm', key, buf.subarray(1, 1 + NONCE));
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(buf.subarray(buf.length - TAG));
    return Buffer.concat([d.update(buf.subarray(1 + NONCE, buf.length - TAG)), d.final()]).toString('utf8');
  }

  /** Índice ciego: HMAC del valor normalizado, separado por tipo para que un DNI y un RTN iguales no coincidan. */
  blindIndex(kind: 'doc' | 'rtn', normalized: string): string {
    return `${BLIND_PREFIX}${createHmac('sha256', this.k.indexKey).update(`${kind}\u0000${normalized}`, 'utf8').digest('hex')}`;
  }
}
