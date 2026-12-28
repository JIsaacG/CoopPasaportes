import { rm } from 'node:fs/promises';
import { createStore, loadConfig } from './config.js';
import { seedDatabase, SEED_ADMIN } from './seed/seed.js';

const args = new Set(process.argv.slice(2));
const config = loadConfig();

if (args.has('--reset')) {
  if (config.production) throw new Error('--reset no está permitido en producción');
  if (config.dataStore !== 'fs') throw new Error('--reset solo aplica a DATA_STORE=fs (entorno de prueba)');
  await rm(config.dataDir, { recursive: true, force: true });
  console.log(`[seed] Datos de prueba eliminados: ${config.dataDir}`);
}

const result = await seedDatabase(createStore(config), { empty: args.has('--empty') });
if (result.skipped) {
  console.log('[seed] Ya existen datos; no se modificó nada (use --reset en entorno de prueba).');
} else {
  console.log(`[seed] Listo (rev ${result.revision}). ${args.has('--empty') ? 'Sin datos demo.' : 'Datos DEMO ficticios cargados.'}`);
  console.log(`[seed] Cuenta de revisión: ${SEED_ADMIN.username} / ${SEED_ADMIN.password}  (GERENTE + users.manage; CAMBIAR antes de cualquier uso real)`);
  for (const u of result.demoUsers) console.log(`[seed] Demo ${u.role}: ${u.username} / ${u.password}`);
}
