import { createStore, loadConfig } from './config.js';
import { seedDatabase, SEED_ADMIN } from './seed/seed.js';
import { MemoryDataStore } from './store/memory.js';

// Siembra en memoria y publica el resultado en UN solo commit de la rama de datos de GitHub
// (sembrar comando por comando contra GitHub requiere decenas de commits y es muy lento).
const config = loadConfig();
if (config.dataStore !== 'github') throw new Error('Use DATA_STORE=github');
const target = createStore(config);

const mem = new MemoryDataStore();
await seedDatabase(mem, { empty: process.argv.includes('--empty') });
const seeded = await mem.readAll();

const head = await target.head();
const current = await target.readAll(head);
const changes: Record<string, string | null> = {};
for (const [path, content] of seeded.files) changes[path] = content;
for (const path of current.files.keys()) if (!seeded.files.has(path) && path !== 'README.md') changes[path] = null;

const { rev } = await target.commit({ expectedRev: head, changes, message: 'Siembra de datos de prueba (ficticios)' });
console.log(`[seed-github] ${seeded.files.size} archivos en un commit (rev ${rev}). Usuario de revisión: ${SEED_ADMIN.username}`);
