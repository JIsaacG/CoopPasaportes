# Respaldos y recuperación

Plan de respaldo de coopasaportes (requisito 9 y formato F de [REQUISITOS.md](REQUISITOS.md)). Decisiones del usuario del 19-nov-2026:

- Un respaldo cada noche a las 11:59 p. m. en su Google Drive.
- Corre en GitHub Actions, porque Vercel no puede ejecutar `pg_dump` y sus funciones se cortan antes de bajar todos los adjuntos.
- Las claves de los datos personales van dentro del respaldo cifrado.
- Se guardan 7 respaldos diarios y uno por mes durante 12 meses.

## Plan (formato F)

| Campo | Valor |
|---|---|
| Contenido | La base completa de `main`: estructura, permisos, RLS, disparadores y datos, con `pg_dump` del esquema `coopasaportes` y del registro de migraciones, todo de una sola instantánea. Todos los adjuntos a los que apunta la base: expediente, comprobantes y pagos reportados, cada uno comprobado contra su huella. Las claves `PII_KEY`, `PII_INDEX_KEY` y `PII_KEY_VERSION`. Un manifiesto con filas y huella de cada tabla, debe y haber de la contabilidad, número de eventos de la bitácora, su último hash y el resultado de `audit_verify()`. |
| Destino | La carpeta «coopasaportes respaldos» del Google Drive del usuario. Es independiente de Neon, de Vercel y de Hostinger. |
| Cifrado | Un ZIP con AES-256 (se abre con 7-Zip) que contiene otro ZIP con todo. Sin la contraseña solo se ven `LEEME.txt` y `contenido.zip`, ni siquiera los nombres de las carpetas de los socios. La contraseña tiene al menos 20 caracteres al azar. Riesgo aceptado por el usuario: quien tenga un respaldo y su contraseña puede leer todos los datos personales, porque las claves van adentro. |
| Frecuencia | Diaria, a las 05:59 UTC (11:59 p. m. en Tegucigalpa). GitHub puede atrasarlo unos minutos. También se puede correr a mano desde Actions. |
| Retención | 7 diarios y el primero de cada mes de los últimos 12 meses (`retentionPlan`). Los archivos de la carpeta que no son respaldos no se tocan. |
| RPO propuesto | 24 horas: lo registrado después del último respaldo se pierde si fallan a la vez Neon y su recuperación. La ventana de recuperación de Neon cubre fallas menores. Es un objetivo propuesto, no un resultado demostrado. |
| RTO propuesto | 1 hora: abrir el respaldo, restaurar en una rama, comprobar y volver a desplegar. El ensayo ficticio tardó menos de un minuto en restaurar y verificar; con el volumen real hay que medirlo. |
| Alertas | Si el trabajo falla, GitHub envía un correo al dueño del repositorio. Falla cuando no hay respaldo; cuando falta un adjunto o no coincide su huella; cuando la bitácora tiene problemas o la contabilidad no cuadra (en esos tres casos el archivo igual se guarda); o cuando Drive no recibe el mismo archivo (se comprueba el MD5). |
| Responsable | El usuario administrador del sistema (por definir el nombre y una persona suplente). |
| Última restauración probada | 19-nov-2026, **solo con datos ficticios** (rama `respaldo-ensayo`, copia de `pruebas`, restaurada en `restauracion-ensayo`). Resultado: 43 tablas idénticas fila por fila, bitácora íntegra con el mismo último hash, la misma contabilidad, la misma seguridad (122 políticas RLS, 113 disparadores, permisos y código de funciones), 317 documentos de la aplicación idénticos y 47 de 47 datos personales descifrados con las claves del respaldo. **Todavía no se ha restaurado un respaldo real de `main`.** |

## Piezas

- [0012_rol_de_respaldo.sql](../../apps/api/db/migrations/0012_rol_de_respaldo.sql): grupo `coopasaportes_respaldo`, que solo tiene `SELECT` en todo el esquema y permiso para ejecutar `audit_verify()`.
  - El login `coopasaportes_respaldo_login` lo crea [aplicar.ts](../../apps/api/src/db/aplicar.ts) `--respaldo-en`. Tiene BYPASSRLS, porque `pg_dump` no copia tablas filtradas por RLS y ese atributo no se hereda del grupo. Además sus transacciones son de solo lectura y admite 2 conexiones.
  - Pruebas: *rol del respaldo nocturno (0012)* en `schema.test.ts`. Comprueban que lee todo y que se rechazan escribir, borrar, crear tablas y abrir sesiones.
- [respaldo.ts](../../apps/api/src/db/respaldo.ts): genera el archivo y, con `--drive`, lo sube y aplica la retención. Solo lee e imprime solo conteos.
- [restaurar.ts](../../apps/api/src/db/restaurar.ts): por omisión solo ensaya. Con `--aplicar`, carga y comprueba.
- [drive-autorizar.ts](../../apps/api/src/db/drive-autorizar.ts): autorización de Google Drive, una sola vez. Pide el permiso `drive.file`, con el que solo ve lo que crea.
- [respaldo.yml](../../.github/workflows/respaldo.yml): el trabajo nocturno. Nunca sube el respaldo como artefacto de GitHub.
- Pruebas sin red: [respaldo.test.ts](../../apps/api/src/db/respaldo/respaldo.test.ts). Cubren el archivo cifrado, que no se vean los nombres, la contraseña equivocada, un archivo alterado, la huella de las tablas, la retención y la subida reanudable.

## Activarlo (una vez)

Todo en `main` exige confirmación explícita (CLAUDE.md).

1. **Google Cloud**, con la cuenta dueña del Drive:
   - Crea un proyecto y habilita **Google Drive API**.
   - En **Google Auth Platform**, configura la app como externa y, en **Público**, **publícala** («En producción»). Si queda en pruebas, Google vence la autorización cada 7 días.
   - Crea un cliente de tipo **App de escritorio** y copia su ID y su secreto en `.env.respaldo` (ignorado por Git).
2. **Autorizar Drive:** `cd apps/api && npx tsx --env-file=../../.env.respaldo src/db/drive-autorizar.ts --guardar-en ../../.env.respaldo`. Se abre el navegador; al aceptar se guarda `GOOGLE_REFRESH_TOKEN` y se crea la carpeta «coopasaportes respaldos», que se puede mover dentro de otra carpeta del Drive.
3. **Contraseña de los respaldos:** genera una de 32 caracteres al azar y escríbela en `.env.respaldo` como `RESPALDO_CLAVE`. Guarda además una copia en un gestor de contraseñas o en papel en un lugar seguro, **fuera** de GitHub y de Drive. Sin ella, ningún respaldo se puede abrir.
4. **Base:** aplica `0012` y crea el login del respaldo en `main`. Primero ensaya en una rama copia de `main`. Después: `cd apps/api && npx tsx --env-file=../../.env.neon src/db/aplicar.ts --respaldo-en ../../.env.respaldo --confirmo-main`. Sin `--guardar-en`, la contraseña del login de la API no cambia. Esto también aplica las migraciones pendientes.
5. **Secretos de GitHub** (Settings → Secrets and variables → Actions):
   - `RESPALDO_DATABASE_URL`, `RESPALDO_CLAVE`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_REFRESH_TOKEN`, de `.env.respaldo`.
   - `PII_KEY`, `PII_INDEX_KEY` y `PII_KEY_VERSION`, de `.env.neon`.
   - `HOSTINGER_STORAGE_URL` y `HOSTINGER_STORAGE_TOKEN`, de `.env.importacion`.
   - Si se instala `gh`: `gh secret set -f <archivo>` los carga desde un archivo sin mostrarlos.
6. **Publicar el trabajo:** `respaldo.yml` tiene que estar en la rama `main` del repositorio, porque GitHub solo programa los trabajos de la rama principal. Después, en Actions, córrelo una vez con «Run workflow» y comprueba que el archivo aparezca en Drive.
7. **Primera restauración real:** restaura ese primer respaldo en una rama aislada (los pasos están abajo) y anota el resultado en la tabla del plan.

## Restaurar

Para comprobar un respaldo o recuperarse de una pérdida:

1. Baja el archivo de Drive. Si solo quieres ver un comprobante, ábrelo con 7-Zip y la contraseña; los adjuntos están en `contenido.zip` → `adjuntos/`.
2. Crea una rama de Neon para restaurar, vacía o hija de `importacion`, y prepara su `.env` con `DATABASE_URL_UNPOOLED`, `NEON_BRANCH` y `RESPALDO_CLAVE`. Si vas a reemplazar `main`, crea antes una rama desde `main` para poder volver atrás.
3. Ensaya: `cd apps/api && npx tsx --env-file=<rama> src/db/restaurar.ts --archivo <respaldo.zip>`. Comprueba la contraseña y la huella de cada archivo y dice qué haría.
4. Restaura: agrega `--aplicar`, más `--reemplazar` si la rama ya tiene datos. Comprueba que cada tabla quedó con las mismas filas y la misma huella, la bitácora (`audit_verify` y último hash) y la contabilidad.
5. Adjuntos: `--subir-adjuntos` (con `HOSTINGER_*`) sube los que falten o no coincidan, en la misma ruta.
6. Claves: `--guardar-claves-en <archivo>` deja `PII_KEY` y `PII_INDEX_KEY` del respaldo. Si la API usa otras claves, pon esas en Vercel. El script avisa si las de la rama no coinciden.
7. Para que el sitio use la base restaurada:
   - Si se restauró en `main`, basta con volver a desplegar la API en Vercel.
   - Si es otra rama o un proyecto nuevo, crea el login de la API con `aplicar.ts --guardar-en` y cambia `DATABASE_URL_APP` en Vercel.
   - Si el código tiene migraciones más nuevas que el respaldo, `aplicar.ts` las aplica.

## Pendiente

- Activación del 20-nov-2026: pasos 1 a 6 hechos. Proyecto de Google Cloud `coopasaportes-respaldos`, con la app publicada; su página principal y su política de privacidad apuntan por ahora a `https://coopasaportes.vercel.app`, porque el sitio todavía no tiene página de privacidad. 0012 y el login en `main`, después de ensayarlos en una copia de `main`: 43 tablas, 135 adjuntos, ZIP de 19.3 MB en 34 s. 10 secretos en GitHub. Falta el paso 7: restaurar un respaldo real en una rama aislada.
- Nombrar a la persona responsable y a una suplente, que sepan dónde está la contraseña.
- Cambiar la contraseña de los respaldos si se sospecha que se filtró; los respaldos viejos siguen con la anterior.
- Proteger la cuenta de Google con verificación en dos pasos: quien entre a ella tiene los archivos (aunque cifrados).
- Medir el tamaño y el tiempo con los datos reales. Drive gratuito tiene 15 GB compartidos con Gmail y Fotos.
- Fijar las acciones de GitHub (`actions/checkout`, `actions/setup-node`) por su SHA en lugar de la etiqueta de versión.
