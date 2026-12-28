// Genera .vercel/output (Build Output API v3): web estática + API empaquetada en una sola función.
// Empaquetar evita depender de que Vercel compile los paquetes TypeScript del monorepo.
import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';

const out = '.vercel/output';
const fn = `${out}/functions/api/index.func`;
await rm(out, { recursive: true, force: true });
await mkdir(fn, { recursive: true });

await cp('apps/web/dist', `${out}/static`, { recursive: true });

await build({
  entryPoints: ['apps/api/src/vercel.ts'],
  outfile: `${fn}/index.mjs`,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});

await writeFile(`${fn}/.vc-config.json`, JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', maxDuration: 30 }, null, 2));
await writeFile(`${out}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '/api/(.*)', dest: '/api/index' },
    { handle: 'filesystem' },
  ],
  // El cron de recordatorios se declara solo en vercel.json: declararlo también aquí hace que Vercel rechace el despliegue
  // (duplicated_cron_job).
}, null, 2));
console.log('[build-vercel] .vercel/output listo');
