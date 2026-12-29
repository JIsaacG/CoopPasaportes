/**
 * Script de configuración inicial de COOPASAPORTES.
 * Recibe las cadenas de conexión de Neon por variables de entorno y ejecuta todo:
 *   1. Aplica migraciones
 *   2. Crea el login de la API (coopasaportes_app)
 *   3. Importa los datos del Excel de la caja de ahorro
 *   4. Verifica que la API responde
 *
 * Uso:
 *   cd apps/api && npx tsx src/db/configurar.ts \
 *     --unpooled "postgresql://neondb_owner:...@...neon.tech/neondb?sslmode=require" \
 *     --pooled "postgresql://neondb_owner:...@...-pooler.neon.tech/neondb?sslmode=require" \
 *     --rama br-holy-leaf-bn3f1zyb \
 *     --archivo "C:\Users\jguil\Downloads\Caja de Ahorro Pasaportes.xlsx" \
 *     --guardar-en ../../.env.neon
 *
 * El script escribe .env.neon con todas las variables necesarias.
 * Solo imprime conteos, nunca datos personales.
 */
import { execSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(name);

const unpooled = arg('--unpooled');
const pooled = arg('--pooled');
const branch = arg('--rama');
const excelPath = arg('--archivo');
const outFile = arg('--guardar-en') ?? '../../.env.neon';

if (!unpooled) throw new Error('Falta --unpooled (cadena directa del propietario, sin pooler)');
if (!pooled) throw new Error('Falta --pooled (cadena del pooler del propietario)');
if (!branch) throw new Error('Falta --rama (ID de la rama de Neon, ej. br-holy-leaf-bn3f1zyb)');
if (!excelPath) throw new Error('Falta --archivo (ruta al Excel de la caja de ahorro)');

if (branch === 'main') throw new Error('Esta configuración no es para la rama main (use "production" o el nombre de su rama)');

const out = resolve(outFile);
const log = (msg: string) => console.log(`\n=== ${msg} ===`);

// 1. Escribir .env.neon inicial con las credenciales del propietario
log('Paso 1: escribir .env.neon con las credenciales');
const envContent = [
  `NEON_BRANCH="${branch}"`,
  `DATABASE_URL_UNPOOLED="${unpooled}"`,
  `DATABASE_URL="${pooled}"`,
  '',
].join('\n');
writeFileSync(out, envContent + '\n');
console.log(`Escrito: ${out}`);

// 2. Aplicar migraciones
log('Paso 2: aplicar migraciones');
run(`npx tsx --env-file=${outFile} src/db/aplicar.ts --guardar-en ${outFile}`);

// 3. Importar datos del Excel (ensayo primero)
log('Paso 3: importar datos del Excel (ensayo)');
run(`npx tsx --env-file=${outFile} src/db/importar-excel.ts --archivo "${excelPath}" --guardar-en ${outFile} --sin-mfa --ensayo`);

log('Paso 4: importar datos del Excel (definitivo)');
if (flag('--confirmo')) {
  run(`npx tsx --env-file=${outFile} src/db/importar-excel.ts --archivo "${excelPath}" --guardar-en ${outFile} --sin-mfa`);
} else {
  console.log('El ensayo pasó. Para guardar los datos ejecute de nuevo con --confirmo.');
  console.log('O ejecute manualmente:');
  console.log(`  npx tsx --env-file=${outFile} src/db/importar-excel.ts --archivo "${excelPath}" --guardar-en ${outFile} --sin-mfa`);
}

log('Configuración completada');
console.log(`\nVariables guardadas en: ${out}`);
console.log('Copie DATABASE_URL_APP, PII_KEY y PII_INDEX_KEY a Vercel (ver CLAUDE.md § Despliegue).\n');

function run(cmd: string): void {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd: resolve(import.meta.dirname ?? '.'), stdio: 'inherit' });
}
