/** Respaldo: archivo cifrado, verificación, retención y subida a Drive. Todo con datos ficticios y sin red. */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openAsBlob } from 'node:fs';
import { migrate } from '../migrate.js';
import { Drive, retentionPlan, type DriveFile } from './drive.js';
import {
  BLOB_DIR, DUMP_SCHEMA, FINGERPRINT_SETTINGS, FORMATO, InnerZip, KEYS, backupName, checkPassword, fechaTegucigalpa, leemeText,
  openBackup, tableFingerprints, writeOuterZip, type Manifest} from './formato.js';

const PASS = 'contraseña-de-prueba-0123456789';
let dir: string;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'coopasaportes-respaldo-test-')); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

const baseManifest = (): Omit<Manifest, 'archivos'> => ({
  formato: FORMATO, creado: '2026-11-19T05:59:00.000Z', fecha: '2026-11-18', rama: 'prueba', servidor: '18.7', pg_dump: 'pg_dump 18.7',
  migraciones: ['0001'], tablas: { 'coopasaportes.member': { filas: 2, huella: 'abc' } }, contabilidad: { debe: '0', haber: '0' },
  bitacora: { eventos: 0, ultimo_hash: null, problemas: 0 }, adjuntos: { esperados: 1, guardados: 1, bytes: 4, faltantes: [], huella_distinta: [] }, claves: true});

/** Un respaldo ficticio completo; `tamper` cambia un archivo después de calcular su huella. */
async function makeBackup(name: string, tamper = false): Promise<string> {
  const dump = join(dir, `${name}.dump`);
  await writeFile(dump, Buffer.from('PGDMP ficticio'));
  const innerPath = join(dir, `${name}-contenido.zip`);
  const inner = new InnerZip(innerPath);
  await inner.addFile(DUMP_SCHEMA, dump);
  await inner.addBytes(KEYS, new TextEncoder().encode('PII_KEY="ficticia"\n'));
  await inner.addBytes(`${BLOB_DIR}documents/socios/0001_ana_ficticia/expediente/dni.jpg`, new Uint8Array([1, 2, 3, 4]));
  if (tamper) inner.files[DUMP_SCHEMA]!.sha256 = '0'.repeat(64);
  await inner.close({ ...baseManifest(), archivos: inner.files });
  const out = join(dir, `${name}.zip`);
  await writeOuterZip(out, innerPath, PASS, leemeText('2026-11-18'));
  return out;
}

describe('archivo de respaldo', () => {
  it('se abre con la contraseña, trae todo y cada archivo coincide con su huella', async () => {
    const work = await mkdtemp(join(dir, 'abrir-'));
    const m = await openBackup(await makeBackup('ok'), PASS, work);
    expect(m.rama).toBe('prueba');
    expect(Object.keys(m.archivos).sort()).toEqual([`${BLOB_DIR}documents/socios/0001_ana_ficticia/expediente/dni.jpg`, DUMP_SCHEMA, KEYS].sort());
    expect(await readFile(join(work, 'adjuntos', 'documents', 'socios', '0001_ana_ficticia', 'expediente', 'dni.jpg'))).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it('sin la contraseña solo se ven LEEME.txt y contenido.zip (ni un nombre de socio), y el contenido va cifrado', async () => {
    const z = new ZipReader(new BlobReader(await openAsBlob(await makeBackup('nombres'))));
    const entries = await z.getEntries();
    await z.close();
    expect(entries.map((e) => [e.filename, e.encrypted])).toEqual([['LEEME.txt', false], ['contenido.zip', true]]);
  });

  it('rechaza una contraseña equivocada y un archivo alterado', async () => {
    await expect(openBackup(await makeBackup('mala'), 'otra-contraseña-cualquiera-123', await mkdtemp(join(dir, 'mala-')))).rejects.toThrow(/contraseña del respaldo no es la correcta/);
    await expect(openBackup(await makeBackup('alterado', true), PASS, await mkdtemp(join(dir, 'alt-')))).rejects.toThrow(/incompleto o alterado.*cambió base\/coopasaportes.dump/);
  });

  it('pide una contraseña larga', () => {
    expect(() => checkPassword('corta')).toThrow(/al menos 20/);
    expect(() => checkPassword(undefined)).toThrow(/RESPALDO_CLAVE/);
    expect(checkPassword(PASS)).toBe(PASS);
  });

  it('el nombre lleva la fecha de Tegucigalpa (las 23:59 del 18 son las 05:59 UTC del 19)', () => {
    expect(fechaTegucigalpa(new Date('2026-11-19T05:59:00Z'))).toBe('2026-11-18');
    expect(backupName('2026-11-18')).toBe('coopasaportes_respaldo_2026-11-18.zip');
  });
});

describe('huella de las tablas', () => {
  it('es la misma si nada cambia y distinta si cambia una fila', async () => {
    const lite = await PGlite.create();
    const db = { exec: async (s: string) => { await lite.exec(s); }, query: async <T>(s: string, p?: unknown[]) => (await lite.query(s, p)).rows as T[] };
    await migrate(db);
    await db.exec(FINGERPRINT_SETTINGS);
    await db.exec("INSERT INTO coopasaportes.settings (name, contribution_day, test_environment) VALUES ('Ficticia', 30, true)");
    const a = await tableFingerprints(db);
    expect(a['coopasaportes.settings']).toMatchObject({ filas: 1 });
    expect(a['public.coopasaportes_schema_migrations']!.filas).toBeGreaterThanOrEqual(12);
    expect(await tableFingerprints(db)).toEqual(a);
    await db.exec("UPDATE coopasaportes.settings SET name = 'Otra'");
    expect((await tableFingerprints(db))['coopasaportes.settings']!.huella).not.toBe(a['coopasaportes.settings']!.huella);
    await lite.close();
  }, 60_000);
});

describe('retención en Drive', () => {
  const f = (d: string, created = `${d}T06:00:00Z`, id = d): DriveFile => ({ id, name: `coopasaportes_respaldo_${d}.zip`, createdTime: created });

  it('7 diarios y el primero de cada mes durante 12 meses; nunca toca otros archivos', () => {
    const days = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2026, 10, 18) - i * 86_400_000).toISOString().slice(0, 10));
    const other: DriveFile = { id: 'x', name: 'notas.txt' };
    const { keep, remove } = retentionPlan([...days.map((d) => f(d)), other], '2026-11-18');
    const kept = keep.map((k) => k.id).sort();
    expect(kept.filter((d) => d >= '2026-11-12')).toEqual(['2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18']);
    expect(kept.filter((d) => d < '2026-11-12')).toEqual(['2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01',
      '2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01']);
    expect(remove).not.toContainEqual(other);
    expect(keep.length + remove.length).toBe(400);
  });

  it('si hay dos del mismo día se queda el más reciente', () => {
    const { keep, remove } = retentionPlan([f('2026-11-18', '2026-11-19T05:59:00Z', 'viejo'), f('2026-11-18', '2026-11-19T07:00:00Z', 'nuevo')], '2026-11-18');
    expect(keep.map((k) => k.id)).toEqual(['nuevo']);
    expect(remove.map((k) => k.id)).toEqual(['viejo']);
  });
});

describe('subida a Google Drive', () => {
  it('sube por partes, reanuda tras un corte y devuelve el MD5 de Drive', async () => {
    const data = Buffer.alloc(9 * 1024 * 1024 + 123, 7);
    const path = join(dir, 'subida.zip');
    await writeFile(path, data);
    const received = Buffer.alloc(data.length);
    let got = 0;
    let cut = true;
    const calls: string[] = [];
    const fake = (async (url: string | URL, init: RequestInit = {}) => {
      const u = String(url);
      const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json', ...headers } });
      if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'acceso-ficticio' });
      if (u.includes('uploadType=resumable')) {
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer acceso-ficticio');
        return new Response(null, { status: 200, headers: { Location: 'https://subida.test/sesion' } });
      }
      if (u === 'https://subida.test/sesion') {
        const range = (init.headers as Record<string, string>)['Content-Range']!;
        calls.push(range);
        if (range.startsWith('bytes */')) return new Response(null, { status: 308, headers: got ? { Range: `bytes=0-${got - 1}` } : {} });
        if (cut && got > 0) { cut = false; throw new Error('conexión cortada'); }
        const [, s, e] = /bytes (\d+)-(\d+)\//.exec(range)!;
        Buffer.from(init.body as Uint8Array).copy(received, Number(s));
        got = Number(e) + 1;
        if (got < data.length) return new Response(null, { status: 308, headers: { Range: `bytes=0-${got - 1}` } });
        return json({ id: 'archivo1', name: 'subida.zip', size: String(data.length), md5Checksum: createHash('md5').update(received).digest('hex') });
      }
      throw new Error(`inesperado: ${u}`);
    }) as typeof fetch;
    const drive = new Drive({ clientId: 'c', clientSecret: 's', refreshToken: 'r' }, fake);
    const up = await drive.upload('carpeta', 'subida.zip', path);
    expect(up.md5Checksum).toBe(createHash('md5').update(data).digest('hex'));
    expect(received.equals(data)).toBe(true);
    expect(calls.some((c) => c.startsWith('bytes */'))).toBe(true);
  });

  it('una autorización vencida dice cómo renovarla', async () => {
    const fake = (async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), { status: 400 })) as unknown as typeof fetch;
    await expect(new Drive({ clientId: 'c', clientSecret: 's', refreshToken: 'r' }, fake).ensureFolder('coopasaportes respaldos')).rejects.toThrow(/drive-autorizar/);
  });
});
