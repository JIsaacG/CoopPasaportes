# Configuración de la API y manejo de secretos

## Variables de entorno de la API (`apps/api`)

| Variable | Obligatoria | Valor por defecto | Descripción |
|---|---|---|---|
| `PORT` | No | `8787` | Puerto en el que escucha la API. |
| `CORS_ORIGINS` | Sí, en producción | — | Orígenes permitidos para el navegador, separados por coma. Ejemplo: `https://usuario.github.io`. |
| `SESSION_SECRET` | Sí | — | Clave para firmar los tokens de sesión (HMAC). Debe ser larga y aleatoria. Las sesiones duran 8 horas. |
| `SEAL_SECRET` | No | `SESSION_SECRET` | Clave del sello de seguridad de los documentos de préstamo (HMAC-SHA256): de ella salen el código de verificación y el patrón impreso. **No la cambie** después de imprimir documentos: los códigos ya impresos dejarían de verificarse. Recomendado: definirla aparte para poder rotar `SESSION_SECRET` sin afectar los sellos. |
| `DATA_STORE` | No | `fs` | Adaptador de persistencia: `fs` (carpeta `.data/`, para desarrollo) o `github` (rama de datos del repositorio). |
| `GITHUB_REPO` | Si `DATA_STORE=github` | — | Repositorio de datos en formato `propietario/nombre`. |
| `GITHUB_BRANCH` | No | `coopasaportes-data` | Rama que guarda los datos. Debe estar aislada de `main`. |
| `GITHUB_TOKEN` | Si `DATA_STORE=github` | — | Token de acceso con alcance limitado al repositorio. **Solo en el servidor de la API.** |
| `HOSTINGER_STORAGE_URL` | Junto con el token | — | URL `https://` del almacén privado de adjuntos (`infra/hostinger-archivos/index.php`), p. ej. `https://corestructhn.com/archivos/`. Con ambas variables, comprobantes y expedientes se guardan ahí en `documents/socios/<código>_<nombre>/{ahorro,credito,expediente}/`; sin ellas, en el almacén de datos. Los adjuntos anteriores se siguen leyendo de donde estaban. |
| `HOSTINGER_STORAGE_TOKEN` | Junto con la URL | — | Mismo token que `_privado/config.php` en Hostinger. **Secreto. Solo en el servidor de la API.** |
| `SMTP_HOST` | Para enviar recordatorios | — | Servidor de correo saliente. Si falta, el sistema no envía ningún correo. |
| `SMTP_PORT` | No | `587` | `587` (STARTTLS) o `465` (TLS directo). |
| `SMTP_SECURE` | No | `true` solo si el puerto es 465 | Fuerza o desactiva TLS directo. |
| `SMTP_USER` / `SMTP_PASS` | Según el servidor | — | Usuario y contraseña del buzón. Use una **contraseña de aplicación**, no la personal. **Secreto.** |
| `SMTP_FROM` | No | `SMTP_USER` | Remitente que ve el socio, por ejemplo `coopasaportes <avisos@dominio.hn>`. |
| `CRON_SECRET` | Para el envío automático en Vercel | — | Clave aleatoria (16+ caracteres). Vercel la manda en `Authorization: Bearer …` al llamar `/api/cron/reminders`. Sin ella la ruta queda cerrada. **Secreto.** |

Ejemplo para desarrollo local (sin GitHub):

```bash
PORT=8787
CORS_ORIGINS=http://localhost:5173
SESSION_SECRET=cambie-esta-clave-por-una-larga-y-aleatoria
DATA_STORE=fs
```

## Recordatorios de pago por correo

El sistema avisa a cada persona, al correo de su expediente, **10 días, 5 días y 1 día antes** de que venza cada cuota sin pagar.

- **En Vercel**: el cron de `vercel.json` llama `/api/cron/reminders` todos los días a las 14:00 UTC (8:00 a. m. en Tegucigalpa). Cargue `SMTP_*` y `CRON_SECRET` en *Settings › Environment Variables* y vuelva a desplegar.
- **En un servidor propio** (`npm run start -w @coopasaportes/api`): con `SMTP_HOST` definido, la API revisa al arrancar y cada 6 horas.
- Cada aviso enviado queda anotado en `state/reminders/log.json`; no se repite aunque la revisión corra varias veces el mismo día. Si un día no corre, el aviso pendiente sale en la siguiente revisión (por ejemplo, el de 10 días sale a los 9).
- Un correo que el servidor rechaza no se marca como enviado y se reintenta en la siguiente revisión.
- Mientras la **fecha de trabajo esté fija** (`demo_as_of`, demostración con datos históricos) no se envía nada, para no avisar a los socios sobre cuotas de esos datos.
- La pantalla *Más opciones › Recordatorios por correo* muestra el estado, las cuotas de los próximos 10 días, los avisos enviados, y permite mandar un **correo de prueba** o enviar los de hoy a mano.

## Reglas de secretos

1. **Nunca** en el bundle de la web. Las variables que empiezan con `VITE_` se publican en el navegador. Solo pueden usarse para datos públicos, como `VITE_API_URL` y `VITE_BASE`.
2. **Nunca** en el repositorio: ni en el código, ni en `README.md`, ni en `docs/`, ni en archivos `.env` versionados. Agregue `.env` al `.gitignore`.
3. `GITHUB_TOKEN`, los PAT, la clave privada de una GitHub App y los secretos OAuth **solo** viven en el proveedor donde corre la API (variables secretas del servicio).
4. En GitHub Actions, la URL de la API va en **Variables** (`vars.API_URL`), no en secretos, porque se publica en el bundle. Ningún secreto se pasa al paso de compilación de la web.
5. El workflow de Pages no necesita leer la rama de datos ni el token de GitHub.
6. Si un secreto se expone (en un commit, un log o una captura), **revóquelo y genere uno nuevo** de inmediato.
7. Use tokens con vencimiento y con el mínimo permiso necesario. No use un token clásico de alcance amplio.
8. `SESSION_SECRET` y `GITHUB_TOKEN` deben ser distintos en cada entorno (prueba, producción).
