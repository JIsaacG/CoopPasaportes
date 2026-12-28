import { describe, expect, it } from 'vitest';
import { buildZip, crc32, dataUrlBytes } from '../apps/web/src/lib/zip';

/** Lee el directorio central del ZIP y devuelve cada archivo (solo método «store», que es el que genera buildZip). */
function readZip(buf: Uint8Array): Map<string, Uint8Array> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const end = buf.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    const local = v.getUint32(p + 42, true);
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + v.getUint16(local + 26, true);
    const data = buf.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    out.set(name, data);
    p += 46 + nameLen;
  }
  return out;
}

describe('ZIP de la carpeta del socio', () => {
  it('CRC-32 estándar', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('guarda cada archivo en su carpeta, con nombres en UTF-8 y el contenido intacto', async () => {
    const img = dataUrlBytes('data:image/png;base64,iVBORw0KGgo=');
    const csv = new TextEncoder().encode('﻿campo,valor\r\nNombre,Socia de prueba Ñúñez\r\n');
    const blob = buildZip([
      { path: 's_0001_socia_de_prueba/expediente/s_0001_socia_de_prueba_foto.png', data: img },
      { path: 's_0001_socia_de_prueba/ficha.csv', data: csv },
      { path: 's_0001_socia_de_prueba/ahorro/aportaciones.txt', data: new Uint8Array() }], new Date(2026, 1, 5, 11, 27, 28));
    const files = readZip(new Uint8Array(await blob.arrayBuffer()));
    expect([...files.keys()]).toEqual([
      's_0001_socia_de_prueba/expediente/s_0001_socia_de_prueba_foto.png', 's_0001_socia_de_prueba/ficha.csv', 's_0001_socia_de_prueba/ahorro/aportaciones.txt']);
    expect([...files.get('s_0001_socia_de_prueba/expediente/s_0001_socia_de_prueba_foto.png')!]).toEqual([...img]);
    expect(new TextDecoder().decode(files.get('s_0001_socia_de_prueba/ficha.csv')!)).toContain('Ñúñez');
  });
});
