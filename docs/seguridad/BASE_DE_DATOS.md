# Base de datos de coopasaportes: diagnóstico, diseño y verificación

Estado al 4 de noviembre de 2026. Requisitos: [REQUISITOS.md](REQUISITOS.md).

> **Alcance.** Este documento cubre la estructura de la base PostgreSQL (secciones 4, 5 y 8 de los requisitos, y las partes de 2, 3 y 6 que viven en la base).
> El esquema está implementado y probado en PostgreSQL 18 embebido (PGlite) y en Neon (migraciones 0001-0005 en `pruebas` y en `main`, 4-nov-2026).
> **El sitio de producción usa Neon `main` con datos FICTICIOS para pruebas** (`DATA_STORE=postgres`), con el MFA del personal desactivado en `main` por decisión
> del usuario. **Los datos reales siguen en GitHub** y no se cargan en la base hasta completar lo pendiente de la sección 4. Nada aquí convierte al sistema en "seguro" ni "listo para producción".
>
> No se consultó el texto de las normas ISO/IEC ni de OWASP ASVS 5.0.0. Los controles se nombran por su tema, **sin numeración**; la
> correspondencia exacta con cláusulas e identificadores debe confirmarse con los textos oficiales.

## 1. Diagnóstico del modelo actual (documentos JSON en GitHub)

Evidencia tomada del código y de la revisión de integridad del 2-nov-2026, sin nuevas lecturas de producción.

| # | Severidad | Hallazgo | Evidencia | Impacto | Corrección |
|---|---|---|---|---|---|
| 1 | Crítico | La fecha de negocio está fija (`demo_as_of`) con `test_environment: true` sobre datos reales | Revisión de integridad: 34 eventos y 6 asientos con fecha atrasada | Todo lo registrado hoy queda con fecha de julio | Restricción `fecha_fija_solo_en_pruebas` en `settings` |
| 2 | Alto | No hay restricciones en el almacenamiento: nada impide asientos descuadrados, folios repetidos ni referencias a registros inexistentes | `apps/api/src/store/*`: solo escribe archivos | La integridad depende solo del código de la aplicación | Llaves foráneas, únicos, `CHECK` y triggers diferidos (0001, 0002) |
| 3 | Alto | El saldo de caja es un campo editable | `TreasuryAccount.balance` en `packages/contracts/src/index.ts` | Un saldo puede cambiar sin movimiento que lo justifique | Sin columna de saldo: vista `treasury_balance` calculada de los asientos |
| 4 | Alto | La bitácora y los asientos se reescriben completos en cada commit | `audit/{mes}.json` es un arreglo que se vuelve a escribir | Se pueden alterar o borrar registros pasados | Tablas de solo inserción + cadena de hashes + verificación (`audit_verify`) |
| 5 | Alto | La revocación de sesiones vive en memoria de cada instancia | `apps/api/src/auth/token.ts` (`revoked = new Map`) | En serverless, cerrar sesión o desactivar a alguien no revoca su token en otras instancias | Tabla `user_session` + revocación automática al cambiar rol, permisos, contraseña o estado |
| 6 | Medio | El límite de intentos de acceso vive en memoria | `apps/api/src/auth/loginLimiter.ts` | Cada instancia cuenta por separado | `login_attempt` + `auth_retry_after` / `auth_record_attempt` (compartido) |
| 7 | Alto | No se impide que quien solicita un crédito lo apruebe | `apps/api/src/handlers/loans.ts:147` solo compara las dos aprobaciones entre sí | Autoaprobación de créditos | `CHECK no_autoaprobacion` en `loan` y trigger en `loan_approval` |
| 8 | Alto | Un mismo usuario es gerente y administra usuarios | `admincoopasaportes`: rol `GERENTE` + `users.manage` | Sin separación de funciones | **Riesgo aceptado** por la cooperativa (2-nov-2026, ver §2 *Cuentas por producto*): solo gerencia puede combinarlo y sus movimientos los revisa otra persona |
| 9 | Alto | Datos personales en texto plano y fotos de identidad en Git | `state/members/*.json`, `documents/members/*` en la rama de datos | Exposición y borrado imposible del historial | `member_pii` solo admite texto cifrado; los archivos van a almacenamiento privado (Hostinger, `infra/hostinger-archivos`) con solo su referencia en la base |
| 10 | Medio | Contraseñas con scrypt `N=16384`; el requisito pide Argon2id | `apps/api/src/auth/password.ts:3` | Por debajo de lo exigido | La base acepta Argon2id y scrypt solo como formato heredado; la aplicación debe migrar al iniciar sesión |
| 11 | Medio | Token de sesión en `sessionStorage`, no en cookie `HttpOnly` | `apps/web/src/api/client.ts:4-12` | Un XSS podría leerlo | Fase de autenticación (fuera de la base) |
| 12 | Medio | Nada impide registrar dos veces la misma referencia bancaria | Recibos sin índice único | Pago duplicado | Índice único `receipt_referencia_uq` (salvo recibo anulado) |
| 13 | Alto | Dependencias con vulnerabilidades: 11 (2 críticas en herramientas de prueba, 4 altas; `fastify` en producción) | `npm audit`, 2-nov-2026 | Riesgo en la API | Fuera de la base: actualizar en su propia tarea |

## 2. Diseño

Migraciones en [apps/api/db/migrations](../../apps/api/db/migrations), aplicadas por [migrate.ts](../../apps/api/src/db/migrate.ts) en orden, cada una en una transacción, con suma de verificación: **una migración aplicada nunca se edita; los cambios van en una nueva.**

| Migración | Contenido |
|---|---|
| `0001_esquema_base` | Dominios monetarios, catálogos, 36 tablas, llaves, únicos, `CHECK` e índices |
| `0002_integridad_y_auditoria` | Solo inserción, partida doble, recibos que cuadran, reversos espejo, saldos no negativos, transiciones de préstamos y productos, cierres, historial de cambios, bitácora encadenada, conciliación |
| `0003_roles_sesiones_y_rls` | Roles, sesiones verificadas, contexto por transacción, límite de intentos, recuperación de contraseña, privilegios por tabla y 103 políticas de RLS |
| `0004_cuentas_por_producto` | Alcance por producto de cada usuario aplicado con RLS, administrador general (riesgo aceptado) y `movement_review` (revisión independiente de movimientos) |
| `0005_adaptador_aplicacion` | Lo que necesitó el adaptador: `data_version()` (caché de lecturas), índice ciego del RTN (`rtn_key`, único), dividendo de liquidación justificado por su evento, recorte de la tabla real al anular un pago (solo filas sin pagos vigentes), corrección de la expresión de `object_key` (la de 0001 superaba el límite de PostgreSQL y rechazaba todo adjunto) y lectura de datos personales para la tarea automática de recordatorios |
| `0006_comprobante_pendiente` | Cobro registrado por gerencia sin comprobante (carga histórica), con motivo; el comprobante se adjunta después (decisión del 11-nov-2026) |
| `0007_pagos_reportados` | Pagos que el socio reporta desde su portal con el comprobante (`payment_report`) y su aprobación o rechazo (`payment_report_decision`), los dos de solo inserción; cuenta fija de cada producto para esos pagos (`settings.portal_accounts`). Decisión del 11-nov-2026 |
| `0011_peticiones_de_prestamo` | Préstamos que el socio pide desde su portal (`loan_request`) y su registro como solicitud o rechazo (`loan_request_decision`), los dos de solo inserción; el solicitante de un préstamo del sistema es la sesión que lo registra, salvo que lo respalde una petición abierta del socio (mismo afiliado y producto, monto igual o mayor), y no se cambia después. Decisión del 19-nov-2026 |
| `0015_prestamo_por_partes` | Préstamo aprobado por más de lo que hay en caja y entregado por partes: cada entrega (`loan_draw`) con su asiento exacto a la cartera y su anulación (`loan_draw_reversal`, solo gerencia, solo la última, nunca el desembolso, con el asiento espejo), las dos de solo inserción; lo entregado no pasa de lo aprobado; dejar de entregar lo que falta queda con motivo y no se reabre; la fila de la tabla real con una entrega vigente no se borra; la conciliación compara la cartera con lo entregado. Decisión del 4-dic-2026 |

### Dinero
- Dominios `dinero` (máx. ±999 999 999 999.99, **2 decimales; se rechaza, no se redondea**), `dinero_no_neg`, `monto` (> 0) y `tasa`. Ninguna columna usa coma flotante (lo verifica una prueba recorriendo el tipo base real de todas las columnas).
- Moneda única `HNL`. El redondeo y el cálculo de intereses siguen en la aplicación con `decimal.js` (`ROUND_HALF_UP` a 2 decimales, `apps/api/src/util/money.ts`); la base rechaza cualquier importe con más precisión.

### Roles de base de datos
| Rol | Uso | Privilegios |
|---|---|---|
| Propietario (en Neon `neondb_owner`) | Solo migraciones e importación | Dueño de los objetos |
| `coopasaportes_app` | Grupo de la aplicación, **sin login** | Sin propiedad, sin `BYPASSRLS`, sin `CREATE`; ninguna tabla le concede `DELETE` ni `TRUNCATE` (salvo el plan de pagos de un préstamo sin desembolsar) |
| Login de la aplicación | Se crea **por SQL** (no por la consola de Neon, que concede `neon_superuser`) y se hace miembro de `coopasaportes_app` | Lo del grupo |
| `coopasaportes_lectura` | Auditor por SQL | Solo lectura de lo financiero y la bitácora; sin datos personales cifrados, expedientes ni credenciales |

### Contexto de sesión y RLS
1. La aplicación verifica la contraseña (con `auth_user_for_login`) y llama a `session_create`. La base genera el token y guarda **solo su hash**; la aplicación no puede leer `user_session`.
2. **Cada transacción** de la aplicación empieza con `SELECT * FROM coopasaportes.ctx_open($token)`. La base valida la sesión (vigente, no revocada, usuario activo) y obtiene usuario, rol y socio **de sus propias tablas**: la aplicación no puede declarar otro rol ni otro socio.
3. El contexto queda atado a la transacción (conexión + hora de inicio). Si una conexión del pool lo arrastrara, en la transacción siguiente ya no vale. **Sin contexto no se ve ni se escribe nada.**
4. Las políticas dan al socio solo lo suyo; al personal según su rol; datos personales solo a gerencia y caja; escritura financiera solo con MFA verificado (`security_policy.mfa_required_for_staff`); aprobaciones, reversos y productos solo a gerencia; usuarios solo a administración técnica con autenticación reciente.

### Integridad financiera
- **Asientos:** al confirmar la transacción, cada asiento tiene al menos dos líneas y cuadra; cada línea es debe **o** haber. Un reverso debe ser el espejo exacto del asiento que revierte y llevar motivo.
- **Recibos:** las líneas suman el total; folio único; la misma referencia bancaria no se registra dos veces en la misma cuenta. Un recibo confirmado no cambia: solo se anula con `receipt_reversal` (motivo, asiento espejo, gerencia con autenticación reciente), que marca el recibo y permite anular una sola vez sus movimientos.
- **Ahorro:** un movimiento del sistema no deja saldo negativo.
- **Préstamos:** solo transiciones válidas; nadie aprueba lo que solicitó; condiciones (`contract`), monto, plazo, producto y aval fijos al aprobar; el plan de pagos fijo al desembolsar. Reabrir un préstamo pagado solo es válido si en la misma transacción se anuló un recibo que le abonaba.
- **Productos:** una versión aprobada no cambia sus condiciones; solo una versión activa por producto.
- **Concurrencia:** cada actualización incrementa `revision`; el adaptador escribe con `WHERE revision = esperada` y una escritura con revisión vieja no afecta filas. Idempotencia por `idempotency_key` (única).
- **Conciliación:** vista `reconciliation` (aportaciones, navideño y cartera según registros vs. contabilidad).

### Auditoría e historial
- `audit_log`: solo inserción, el actor y la hora los fija la base a partir de la sesión verificada (la aplicación no puede atribuir un registro a otra persona ni fecharlo); resultado `OK`/`DENEGADO`/`ERROR` con motivo obligatorio si no es `OK`; identificador de correlación; un `CHECK` rechaza detalles con contraseñas, tokens, secretos o cadenas de conexión.
- Cadena de hashes: cada registro incluye el hash del anterior; `audit_verify()` detecta alteraciones, incluso hechas por el propietario.
- **No es inmutable:** el propietario de la base puede desactivar triggers y reescribir toda la cadena. Por eso hace falta una copia externa con el último hash publicado (pendiente, sección 4).
- `row_history`: cada cambio de una fila de estado guarda la versión anterior y quién la hizo (de los datos cifrados solo se registra qué campos cambiaron).

### Datos personales
- `member` guarda lo necesario para operar y buscar; el documento solo como índice ciego (`doc_key`) y últimos dígitos (`doc_last4`).
- `member_pii` solo admite el formato cifrado (versión `0x01` + nonce + texto cifrado + etiqueta). **La base no puede probar que algo está cifrado**: impide guardar texto plano por descuido; la garantía real es el módulo de cifrado de la aplicación (pendiente).
- Expedientes y comprobantes: solo referencia al objeto privado, tipo permitido, tamaño máximo (5 MB) y huella SHA-256.

### Cuentas por producto y administrador general (decisión del 2-nov-2026)

Cada cuenta de producto registra solicitudes, cobros y desembolsos **solo de su producto**; todo queda en la bitácora de movimientos para su revisión. El alcance se valida en el servidor ([scope.ts](../../apps/api/src/auth/scope.ts)) y en la base (RLS de 0004).

**Cambio del 18-nov-2026 (migración 0010):** la cuenta de un producto también **aprueba y rechaza los préstamos de su producto** (antes solo aprobaba el administrador general). Se mantiene que nadie aprueba un préstamo que él mismo solicitó (`aprobacion_separada` y el servidor), que la caja sin producto asignado no aprueba y que la aprobación es un movimiento revisable por otra persona. Retiros, reversos de recibos, cierres y movimientos de caja siguen siendo del administrador general. Riesgo que queda: el personal que además es socio podría aprobar un préstamo a su propio nombre si otra persona lo solicita, porque su cuenta de trabajo no está vinculada a su ficha de socio; el control es la revisión de movimientos por Consulta.

**Cambio del 19-nov-2026 (migración 0011):** el socio **pide préstamos desde su portal**. La petición no es una solicitud: la cuenta del producto la registra como solicitud **a nombre del socio** (y entonces ella misma la puede aprobar) o la rechaza con un motivo que el socio ve. La base exige que la petición la haga la cuenta de socio del propio afiliado y que la solicitud registrada sea del mismo afiliado y producto, por un monto no mayor; fuera de eso, el solicitante es siempre quien registra. La cuenta de un producto ahora también **activa afiliados nuevos** (suspender, retirar o reactivar sigue siendo de gerencia) y **consulta solo lo de su producto**: sus préstamos, los recibos que lo tocan, las cuentas de caja de su área y sus reportes; libro diario, cierres, informe anual y evolución son de gerencia (filtro en el servidor, [scope.ts](../../apps/api/src/auth/scope.ts)). Riesgo que queda: con una petición, la misma persona prepara y aprueba la solicitud; el control es que la petición sale de la sesión del socio, el tope del monto pedido y la revisión de movimientos por Consulta. Quien crea la cuenta de socio conoce su contraseña inicial hasta que el socio la cambia.

| Cuenta | Rol | Alcance | Puede | No puede |
|---|---|---|---|---|
| `spinoff` | Operador con alcance | `RAPIDO` (SPIN OFF) | Solicitar, aprobar, cobrar y desembolsar créditos SPIN OFF | Aprobar lo que solicitó; operar otros productos; cobrar aportaciones o navideño |
| `prestamo.general` | Operador con alcance | `NORMAL`, `MORA` y las aportaciones (Cuenta General) | Solicitar, aprobar, cobrar y desembolsar créditos generales; cobrar aportaciones | Aprobar lo que solicitó; operar SPIN OFF o navideño |
| `ahorro.navideno` | Operador con alcance | `NAVIDENO` | Solicitar, aprobar, cobrar y desembolsar créditos navideños; recibir depósitos navideños | Aprobar lo que solicitó; operar otros productos; cobrar aportaciones |
| `admin.general` | Gerente + `users.manage` | Todos | Todo: aprobar, desembolsar, retiros, reversos, productos, usuarios, revisar la bitácora | Revisar sus propios movimientos; aprobar un crédito que él mismo solicitó |
| Consulta (p. ej. Junta de Vigilancia) | Consulta | — | Ver y **revisar la bitácora**, incluidos los movimientos del administrador general | Registrar operaciones |

**Riesgo aceptado.** El administrador general aprueba movimientos y además administra usuarios, contra la separación de funciones de los requisitos (sección 3). La cooperativa lo decidió así. Controles compensatorios:
- La revisión de movimientos prohíbe revisar lo propio (servidor y `movement_review`): los movimientos del administrador general solo los puede revisar otra persona; se recomienda una cuenta de Consulta para la Junta de Vigilancia y una revisión periódica.
- Bitácora encadenada por hash e historial de cambios de usuarios (quién cambió roles, permisos y alcances).
- La base sigue impidiendo que caja, consulta o procesos automáticos administren usuarios (`solo_gerencia_combina_admin`) y que alguien apruebe lo que solicitó (`no_autoaprobacion`).

Ninguna de estas medidas elimina el riesgo: si el administrador general actúa de mala fe, solo una revisión independiente y oportuna lo detecta.

### Pagos reportados desde el portal del socio (decisión del 11-nov-2026)

El socio o cliente reporta un pago que ya hizo (cuota o abono a un préstamo, aportación mensual o depósito navideño) y sube el comprobante. **El reporte no es un cobro**: no mueve dinero, saldos ni contabilidad. Lo verifica la cuenta que opera ese producto (o una sin alcance, como gerencia); al aprobarlo se registra el recibo oficial en la cuenta fija del producto (Ajustes generales), y al rechazarlo el socio ve el motivo. Servidor: [paymentReports.ts](../../apps/api/src/handlers/paymentReports.ts). Base: 0007.

- Solo el propio socio inserta un reporte, a su nombre y de su afiliado (RLS). El personal no reporta: registra el cobro directamente.
- Un disparador exige coherencia: el préstamo es del mismo afiliado, de ese producto y está vigente; solo los socios reportan aportaciones; el depósito no es futuro.
- Decide solo personal con escritura y con el producto en su alcance (RLS con `ctx_product_ok`), a su propio nombre. El rechazo exige motivo. La aprobación exige un recibo del mismo afiliado con ese comprobante, y si se corrigió el monto o la fecha de lo reportado, el motivo de la corrección.
- **Adjuntos.** Mientras espera, el comprobante está en `documents/pendientes_de_verificacion/<socio>/`. Al aprobarse pasa a la carpeta oficial del producto (`socios/<socio>/prestamos/…` o `ahorro/…`) con el folio del recibo; al rechazarse, a `socios/<socio>/pagos_rechazados/`. La base guarda la ruta final y su huella SHA-256, y rechaza el cambio si no coincide con la del archivo que subió el socio.
- Reporte y decisión son de solo inserción: una decisión por reporte y sin cambios ni borrados, ni siquiera como propietario. Corregir un pago aprobado es reversar su recibo.

### Adaptador de la aplicación (fase 1)

Con `DATA_STORE=postgres` la API usa [db/backend.ts](../../apps/api/src/db/backend.ts) en lugar de los documentos JSON. Los handlers no cambiaron: siguen trabajando sobre documentos, y [db/mapa.ts](../../apps/api/src/db/mapa.ts) los traduce a las tablas y de vuelta.
- **Sesiones en la base.** El inicio de sesión verifica la contraseña con `auth_user_for_login` y abre la sesión con `session_create`. El token lo genera la base, que guarda solo su hash. Cada petición valida el token y extiende la inactividad (`session_touch`). El límite de intentos es compartido (`auth_retry_after` / `auth_record_attempt`). Cerrar sesión la revoca en la base. Cambiar la propia contraseña (`user_set_own_password`) cierra todas las sesiones del usuario y la API entrega una nueva.
- **Cada consulta y cada comando es una transacción `SERIALIZABLE`** que empieza con `ctx_open(token)`. El usuario sale de la sesión verificada por la base y RLS decide qué filas se ven. Los cambios se escriben como diferencias: filas nuevas, actualizaciones con `WHERE revision = la leída`, anulaciones vinculadas a su reverso, y borrado solo donde la base lo permite. Si una escritura choca con otra transacción concurrente, se reintenta.
- **Autenticación reciente.** Para usuarios, ajustes, anulación de cobros y cambio de contraseña, la API responde `REAUTH_REQUIRED` y la web pide de nuevo la contraseña (`POST /auth/reauth`, `session_reauth`).
- **Datos personales cifrados** en [db/cifrado.ts](../../apps/api/src/db/cifrado.ts): AES-256-GCM con nonce aleatorio de 12 bytes por valor. El dato adicional autenticado ata cada valor a su socio y su campo. La clave va en `PII_KEY` (versión en `PII_KEY_VERSION`, anteriores en `PII_KEY_V<n>`). `doc_key` y `rtn_key` son HMAC-SHA256 con otra clave, `PII_INDEX_KEY`. Las respuestas guardadas para la idempotencia también van cifradas. La bitácora ya no registra el documento ni el RTN anteriores al editar la identidad de un socio.
- **Tarea automática** (recordatorios por cron): abre una sesión del usuario `SISTEMA`, que no puede iniciar sesión por la API, y la cierra al terminar.
- **Adjuntos**: en Hostinger o, fuera de producción, en `DATA_DIR/adjuntos`. La base guarda la referencia, el tipo, el tamaño y la huella SHA-256. Un reemplazo marca la fila anterior como dada de baja; no la borra.
- **Separación de funciones en el servidor**: quien solicita un crédito no lo aprueba, ahora también en la API y no solo en la base.
- **Verificación.** Todas las pruebas de la API corren también sobre PostgreSQL (`TEST_STORE=postgres`: PGlite, rol `coopasaportes_app`, siembra ficticia ejecutada con comandos y sesiones reales). [postgres.test.ts](../../apps/api/src/postgres.test.ts) comprueba lo que queda guardado: sin datos personales en claro, índices ciegos, idempotencia cifrada, sesiones, límite de intentos y autenticación reciente.

## 3. Matriz de verificación (base de datos)

Pruebas: [schema.test.ts](../../apps/api/src/db/schema.test.ts), 33 pruebas, **33 pasan** (4-nov-2026) en PGlite 0.5.8 / PostgreSQL 18.3 y en la rama `pruebas` de Neon (PostgreSQL 18.6, conexión directa). [neon.pooler.test.ts](../../apps/api/src/db/neon.pooler.test.ts): 4 pruebas, **4 pasan** en Neon por el pooler con el login `coopasaportes_api`. Las del servidor para las cuentas por producto están en [api.test.ts](../../apps/api/src/api.test.ts) (*cuentas por producto y bitácora de movimientos*).

| Requisito | Implementación | Prueba | Resultado | Pendiente |
|---|---|---|---|---|
| Usuario de la aplicación sin propiedad ni `BYPASSRLS` | Rol `coopasaportes_app` | *la aplicación no es propietaria…* | Pasa; en Neon, el login `coopasaportes_api` (por SQL, miembro de `coopasaportes_app`) entra por el pooler sin propiedad ni `BYPASSRLS` (*entra como el login de la API…*) | Crearlo en `main` al migrar |
| Ausencia de contexto no da acceso | RLS + `ctx_session` | *sin contexto no hay acceso…* | Pasa | — |
| Socio solo ve lo suyo | Políticas por `member_id` | *un socio solo ve sus propios datos…* | Pasa | — |
| Contexto derivado de sesión verificada y sin fuga entre conexiones | `ctx_open` + marca de transacción | *un token falso o reutilizado…* | Pasa; en Neon por el pooler, 60 transacciones en paralelo con tokens distintos sin fugas y un contexto fijado por sesión no sobrevive (*60 transacciones en paralelo…*, *un contexto fijado a nivel de sesión…*) | — |
| Revocación al cerrar sesión, vencer o cambiar privilegios | `user_session` + trigger | *la sesión revocada, vencida…*; API: *sesiones en la base…* | Pasa | — |
| MFA para operaciones financieras | `ctx_mfa_ok` | *el personal sin MFA…* | Pasa | Implementar el segundo factor en la aplicación |
| Mínimo privilegio en datos personales | `ctx_pii_read` | *el auditor de consulta…* | Pasa | — |
| Solo gerencia combina administración de usuarios (riesgo aceptado); sin autoescalamiento; autenticación reciente | `CHECK` + triggers + políticas | *administración de usuarios…* | Pasa | Revisión independiente periódica |
| Cada cuenta escribe solo en su producto | RLS de 0004 + `assertProductScope` | *cada cuenta escribe solo en su producto*; API: *cada cuenta opera solo su producto…* | Pasa | Restringir también la consulta de créditos de otros productos si se decide |
| Revisión independiente de movimientos | `movement_review` + `reviewMovements` | *nadie revisa sus propios movimientos…* | Pasa | Crear la cuenta de Consulta para la Junta |
| Dinero con precisión definida, sin coma flotante | Dominios | *los importes tienen 2 decimales…* | Pasa | — |
| Partida doble | Trigger diferido | *un asiento descuadrado…* | Pasa | — |
| Sin edición directa de movimientos confirmados | Solo inserción | *los asientos y movimientos confirmados…* | Pasa | — |
| Saldos derivados de movimientos | Vista `treasury_balance` | *el saldo de caja sale solo de los asientos…* | Pasa | — |
| Pagos duplicados | Únicos de folio y referencia | *un recibo cuadra…* | Pasa | — |
| Reversos vinculados y con motivo | `receipt_reversal` + espejo | *un cobro solo se corrige…* | Pasa | — |
| Saldo de ahorro no negativo | Trigger diferido | *un retiro no deja saldo negativo* | Pasa | — |
| No autoaprobación, transiciones y condiciones fijas | `CHECK` + triggers + `approveLoan` | *préstamos: sin autoaprobación…* | Pasa | — |
| Reglas de crédito versionadas | `product_version` | *las condiciones de un producto aprobado…* | Pasa | — |
| Idempotencia y concurrencia | Único + `revision` | *idempotencia y control de concurrencia* | Pasa; en Neon con dos conexiones simultáneas por el pooler, solo una actualización con la misma revisión tiene efecto (*dos conexiones simultáneas…*) | — |
| Cierres confirmados fijos y sin solapes | Triggers | *un cierre confirmado no cambia…* | Pasa | — |
| Fecha fija solo en pruebas; datos personales no en claro | `CHECK` + dominio + `PiiCipher` | *la fecha de negocio fija…*; API: *los datos personales quedan cifrados…* | Pasa | Procedimiento de rotación y recuperación de claves |
| Conciliación | Vista `reconciliation` | *la conciliación compara…* | Pasa | Conciliar los datos reales al migrar |
| Bitácora con actor de la sesión, sin secretos | Trigger + `CHECK` | *el actor y la hora de la bitácora…* | Pasa | — |
| Límite de intentos compartido; recuperación de un solo uso | Funciones | *límite de intentos compartido…*; API: *sesiones en la base…* | Pasa | Recuperación de contraseña en la aplicación |
| Dividendo justificado, recorte de la tabla real, RTN único, adjuntos, lectura de la tarea automática | 0005 | *ajustes para el adaptador…* | Pasa (PGlite y Neon) | — |
| Pago reportado por el socio: solo el propio socio, coherente; decide el producto con motivo; mismo archivo; solo inserción | 0007 (RLS + disparadores + `CHECK`) | *pagos reportados desde el portal del socio (0007)*; API: *paymentReports.test.ts* | Pasa (PGlite) | — |
| Detección de alteraciones de la bitácora | `audit_verify` | *la cadena de la bitácora detecta…* | Pasa | Copia externa del último hash: la guarda cada respaldo (pendiente de activar, §4.7) |
| Préstamo entregado por partes: entregas exactas, sin pasar de lo aprobado; anulación solo de gerencia, de la última y con espejo; cierre con motivo y fijo | 0015 (RLS + disparadores + `CHECK`) | *préstamo entregado por partes (0015)*; API: *loanDraws.test.ts* | Pasa (PGlite) | Ensayo en la rama `pruebas` de Neon antes de `main` |
| Respaldo de solo lectura: lee todo, no escribe nada | 0012 (rol `coopasaportes_respaldo` + login con BYPASSRLS y solo lectura) | *rol del respaldo nocturno (0012)* | Pasa (PGlite y ensayo en Neon) | Activarlo en `main` |

## 4. Pendiente antes de usar datos reales con esta base

1. **Adaptador de la aplicación (fase 1):** hecho y probado sobre PGlite y contra la rama `pruebas` de Neon por el pooler. Allí se sembraron 211 comandos ficticios con [sembrar.ts](../../apps/api/src/db/sembrar.ts) y se hizo una prueba de humo de la API local (4-nov-2026). Falta:
   - **Rendimiento.** Cada comando lee toda la foto visible (en una sola ida y vuelta) y escribe sentencia por sentencia. Desde Honduras contra `aws-us-east-1` midió unos 0,5 s por consulta y unos 2 s por comando. Falta medirlo desde Vercel, que está en la misma región, y con datos del tamaño real.
   - El historial completo (bitácora y asientos) se lee en cada comando; con años de datos habrá que leerlo por período.
   - La copia de respaldo de la API (`/backup/export`) solo trae lo que RLS deja ver a quien la pide: el respaldo real es el del punto 7.
2. **Autenticación:** las sesiones de la base, el límite de intentos compartido y la autenticación reciente ya están en la aplicación (con PostgreSQL). Falta:
   - Argon2id: la base acepta scrypt solo como formato heredado.
   - Cookies `Secure`/`HttpOnly`/`SameSite`: el token sigue en `sessionStorage`.
   - **MFA.** Sin él, la base no deja al personal registrar operaciones. Solo en ramas de prueba se relaja la política (`sembrar.ts --sin-mfa`).
   - Recuperación de contraseña.
   - Evaluar una solución mantenida (requisito 2).
3. **Cifrado de datos personales:** el módulo está hecho (sección 2). Falta documentar y probar el procedimiento de rotación (volver a cifrar con la versión nueva) y el de recuperación de la clave. Falta también la custodia de `PII_KEY` y `PII_INDEX_KEY` fuera de la base y del repositorio: variables de entorno del servidor y una copia sellada fuera de línea.
4. **Neon:** las ramas `pruebas` y `main` tienen las migraciones 0001-0005, el login `coopasaportes_api` con contraseña generada localmente, TLS `verify-full` y la siembra ficticia. En `pruebas` pasan las 33 pruebas del esquema y, por el pooler, RLS y dos conexiones simultáneas. `main` sirve al sitio de producción con datos ficticios (prueba de humo del 4-nov-2026: consultas de 100-150 ms y un cobro de 0,7 s desde Vercel). Antes de cargar datos reales en `main`:
   - Vaciarla y volver a migrarla.
   - Reactivar el MFA (`security_policy.mfa_required_for_staff = true`), con el MFA ya implementado.
   - Generar claves de datos personales nuevas.
   - Quitar `BLOB_PREFIX`.
   - Los comprobantes de la siembra ficticia de `main` quedaron en el disco local de quien sembró, no en Hostinger: el sitio no los muestra. Notas: Neon solo acepta contraseñas de roles en claro (las reenvía a su plano de control), así que viajan por TLS y nunca se imprimen; en PostgreSQL 16+ el propietario no puede asumir `coopasaportes_app` sin `GRANT … WITH SET TRUE` (solo lo hacen las pruebas); el pooler no conserva `SET` de sesión, por eso `search_path` va por rol.
5. **Migración de datos:** el importador está hecho ([importar.ts](../../apps/api/src/db/importar.ts), 4-nov-2026). Lee el almacén de documentos (GitHub o una carpeta) y lo publica como propietario en una base vacía, en una sola transacción y sin relajar ninguna regla:
   - Los préstamos nacidos en el sistema entran SOLICITADO y recorren sus transiciones válidas. Los importados del respaldo entran tal cual. Los enlaces de refinanciamiento se completan al final.
   - Los cierres históricos (`HIS-…`) reciben un UUID estable, reemplazado en todos los documentos que los citan.
   - Se conservan las fechas de registro del historial; donde no las hay, el orden de inserción.
   - Se lee cada adjunto para guardar su huella; con `--copiar-adjuntos` se suben a Hostinger los que aún estén solo en GitHub.
   - Verifica la cadena de la bitácora y compara la API sobre el origen y sobre lo importado, consulta por consulta. Solo imprime conteos y rutas sin ids.
   - `--ensayo` deshace todo al final. Fuera de `main` solo se ensaya; en `main` exige `--confirmo-main` y el MFA activo en la base.
   - Pruebas: [importar.test.ts](../../apps/api/src/db/importar.test.ts) con la siembra y con un respaldo histórico ficticio (préstamos importados, refinanciamiento, cliente, cierres, uso posterior): la API real sobre PostgreSQL responde igual que sobre los documentos. Ensayo en Neon (rama `importacion`, vacía) con la siembra ficticia: 1 483 operaciones, 262 consultas iguales, 87 s.

   Arranque con solo los afiliados (`--solo-afiliados`, decisión del usuario del 11-nov-2026): ensayo con los datos reales en la rama `importacion` correcto (97 afiliados, 2 usuarios, 6 cuentas de caja en cero; sin préstamos, ahorros, recibos, asientos, cierres ni bitácora; 312 consultas iguales). Las cuentas del portal de socios se insertan al final porque apuntan a su afiliado (`socio_vinculado`).

   Falta: el ensayo de la importación completa con los datos reales (lee GitHub completo y los adjuntos de Hostinger; con permiso), y antes de la importación definitiva: reemplazar `admincoopasaportes` (tiene la contraseña por defecto publicada) por `admin.general` y desactivarla; crear las tres cuentas por producto y una de Consulta para la revisión independiente; definir la fecha de arranque; cifrar los datos personales; subir los adjuntos al almacén privado de Hostinger; anular las operaciones de prueba; verificar conteos, relaciones y conciliación.
6. **Asiento de apertura:** la contabilidad actual no refleja aportaciones, ahorro navideño ni cartera (revisión de integridad). Requiere la validación del contador y la aprobación de la Junta.
7. **Copia externa de la bitácora y respaldos** cifrados e independientes de Neon, con restauración probada (requisito 9). Hecho en código y ensayado con datos ficticios el 19-nov-2026 ([RESPALDOS.md](RESPALDOS.md)): respaldo nocturno con GitHub Actions a Google Drive (base completa con `pg_dump` desde un login de solo lectura, migración 0012, adjuntos de Hostinger, claves de datos personales y último hash de la bitácora, todo en un ZIP cifrado con AES-256) y `restaurar.ts`, que comprueba tabla por tabla que la copia quedó idéntica. Falta: activarlo en `main` (0012, login del respaldo, secretos en GitHub, autorización de Google Drive), la primera restauración de un respaldo real en una rama aislada y la custodia de la contraseña de los respaldos fuera del repositorio y de GitHub.

## 5. Reglas para cambios futuros de la base

- Todo cambio de estructura es una **migración nueva** (`NNNN_descripcion.sql`); nunca se edita una aplicada.
- Cada control nuevo lleva su prueba en `schema.test.ts` que verifique el **motivo** del rechazo, no solo que falle.
- Dinero siempre con los dominios `dinero`, `dinero_no_neg` o `monto`; nunca `real`, `double precision` ni `money`.
- Toda tabla nueva: RLS activada, privilegios mínimos explícitos para `coopasaportes_app` (sin `DELETE` salvo justificación escrita) y, si contiene datos de un socio, política por `member_id`.
- Movimientos financieros: solo inserción; las correcciones son reversos vinculados y con motivo.
- Datos personales nuevos: evaluar si van cifrados en `member_pii`; nunca en la bitácora ni en el historial en claro.
- Funciones `SECURITY DEFINER` siempre con `SET search_path = coopasaportes, pg_catalog` y `EXECUTE` concedido explícitamente.
- Ninguna prueba usa datos reales.
