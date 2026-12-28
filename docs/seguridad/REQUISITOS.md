# Requisitos de seguridad de coopasaportes

> Documento de requisitos definido por la cooperativa el 2 de noviembre de 2026. **Todo cambio al sistema debe cumplirlo.**
> El sistema aún no está completo: lo que todavía no se implementa figura como pendiente en
> [BASE_DE_DATOS.md](BASE_DE_DATOS.md) y en la matriz de verificación. Ningún cambio puede alejarse de estos requisitos.

---

Actúa como arquitecto de software y especialista en seguridad de aplicaciones financieras. Audita e implementa mejoras de seguridad en el sistema web de la cooperativa coopasaportes.

## CONTEXTO

El sistema administra socios, expedientes personales, aportaciones, créditos normales, rápidos y navideños, amortizaciones, pagos, saldos y reportes.

Se utilizará PostgreSQL en Neon, inicialmente en su plan gratuito. Se considera Vercel para el alojamiento y posiblemente Cloudflare. El presupuesto es limitado y preservar la información es una prioridad.

Primero inspecciona el repositorio, sus instrucciones, arquitectura, autenticación, dependencias, esquema de datos y despliegue. Conserva la funcionalidad existente y adapta las mejoras al stack encontrado.

## REFERENCIAS

Usa como referencias:
- ISO/IEC 27001:2022: gestión de seguridad y riesgos.
- ISO/IEC 27002:2022: controles de seguridad.
- ISO/IEC 27701:2025: gestión de privacidad.
- ISO/IEC 27017:2026: seguridad y responsabilidades en la nube.
- ISO/IEC 27018:2025: protección de datos personales en proveedores de nube.
- OWASP ASVS 5.0.0: objetivo nivel 2, incluyendo los requisitos de nivel 1 correspondientes.

No afirmes que el sistema está certificado ni que cumple integralmente una norma sin evidencia. No inventes cláusulas ISO ni identificadores ASVS. Si no puedes consultar el texto de una referencia, indícalo y documenta el control sin atribuirle una numeración inventada.

## 1. EVALUACIÓN INICIAL

Identifica datos sensibles, activos, flujos de información, proveedores y límites de confianza.

Analiza como mínimo:
- Robo de cuentas y sesiones.
- Acceso de un socio al expediente de otro.
- Abuso de privilegios por empleados.
- Filtración de documentos o exportaciones.
- Modificación o duplicación de pagos.
- Alteración de saldos y condiciones de préstamos.
- Pérdida de datos, eliminación accidental e indisponibilidad.
- Agotamiento de cuotas gratuitas.

Entrega hallazgos con severidad, evidencia, impacto y corrección propuesta. Después implementa las correcciones verificables dentro del repositorio.

## 2. AUTENTICACIÓN Y SESIONES

- Usa una solución de autenticación mantenida; evita crear un sistema criptográfico propio.
- Deshabilita el registro público salvo que exista una necesidad explícita.
- Exige MFA para administradores y usuarios que aprueben o ejecuten operaciones financieras.
- Exige MFA también en las cuentas de administración de los proveedores.
- Si la aplicación administra contraseñas, utiliza Argon2id con parámetros actuales de OWASP y comprobados en el entorno de ejecución. Nunca uses texto plano, cifrado reversible ni SHA-256 simple para contraseñas.
- Usa cookies Secure, HttpOnly y SameSite según el flujo de autenticación.
- Implementa caducidad por inactividad, duración máxima y revocación de sesiones al cerrar sesión, desactivar cuentas o cambiar privilegios.
- Los enlaces de recuperación deben ser de un solo uso, tener vencimiento y no revelar si un correo existe.
- Aplica límites de intentos con almacenamiento compartido compatible con serverless; no dependas únicamente de memoria local.
- Solicita autenticación reciente para cambios de privilegios y operaciones especialmente sensibles.

## 3. PERMISOS Y SEPARACIÓN DE FUNCIONES

Propón una matriz con estos roles: administrador técnico, gerente/aprobador, caja/operador, auditor de lectura y socio, si existe portal.

- Aplica denegación por defecto y mínimo privilegio.
- Valida permisos en el servidor para cada acción y cada registro, incluidos archivos, reportes y exportaciones.
- Un socio solamente puede consultar sus propios datos autorizados.
- No confíes en IDs, roles, montos ni estados enviados por el navegador.
- Ocultar botones no cuenta como autorización.
- Evita que una persona solicite y apruebe su propio crédito.
- Separa la administración técnica de las facultades para aprobar movimientos.
- Si el personal disponible impide esa separación, documenta el riesgo y un control de revisión independiente.

## 4. POSTGRESQL Y NEON

- Mantén las credenciales de base de datos en el servidor y fuera del código entregado al navegador.
- Usa conexiones cifradas con verificación del servidor conforme al driver utilizado.
- Separa el usuario de migraciones del usuario de ejecución.
- El usuario de la aplicación no debe ser propietario de tablas ni tener privilegios administrativos o BYPASSRLS.
- Usa consultas parametrizadas y validación de entrada en el servidor.
- Implementa restricciones, claves foráneas, índices únicos y validaciones de integridad en la base.
- Evalúa e implementa RLS para las tablas que necesiten aislamiento por socio u organización, como defensa adicional a la autorización del servidor.
- Si utilizas contexto de usuario para RLS, derívalo de una sesión verificada. Con pooling, establece el contexto dentro de la misma transacción de las consultas y demuestra que no se filtra entre conexiones.
- Prueba que la ausencia de contexto no permite acceso.
- Configura límites y pooling compatibles con Neon y el entorno serverless.
- Separa producción, desarrollo y previews. Las previews no deben usar credenciales ni datos personales de producción.

## 5. INTEGRIDAD FINANCIERA

- Usa NUMERIC/DECIMAL con precisión definida para dinero y una biblioteca decimal en los cálculos de aplicación. No uses coma flotante para cálculos monetarios.
- Define moneda, redondeo, cálculo de intereses y aplicación de pagos.
- Calcula y valida montos en el servidor.
- Registra movimientos de manera transaccional y conserva su trazabilidad.
- Evita editar saldos directamente sin movimientos que los justifiquen.
- Corrige movimientos confirmados mediante reversos vinculados y con motivo.
- Implementa claves de idempotencia y restricciones únicas para impedir pagos duplicados.
- Usa bloqueos o control de concurrencia para evitar inconsistencias ante solicitudes simultáneas.
- Versiona las reglas de crédito y amortización; los cambios no deben modificar retroactivamente préstamos vigentes sin un procedimiento autorizado.
- Incluye conciliación entre movimientos y saldos.

## 6. DATOS PERSONALES Y DOCUMENTOS

- Inventaría los datos recogidos y justifica su finalidad.
- Minimiza la información almacenada y enmascara identificaciones donde no sean necesarias completas.
- No envíes expedientes reales a herramientas de IA ni los uses como datos de prueba.
- No almacenes secretos, expedientes, respaldos o documentos de socios en Git.
- Protege los adjuntos con almacenamiento privado, autorización por objeto y enlaces temporales cuando corresponda.
- Valida tamaño, extensión y contenido de archivos. Evita contenido ejecutable y documenta el análisis antimalware disponible y sus limitaciones.
- Para campos de alto impacto, evalúa cifrado de aplicación con una biblioteca mantenida y cifrado autenticado, por ejemplo AES-256-GCM.
- Si implementas ese cifrado, define generación de nonces, custodia, rotación y recuperación de claves. Mantén las claves fuera de la base de datos y del repositorio.
- Documenta cómo se protege la información en tránsito y en reposo, diferenciando controles del proveedor y de la aplicación.
- Define retención, eliminación o anonimización según la finalidad y las obligaciones aplicables. No borres automáticamente registros financieros sujetos a conservación.

## 7. SEGURIDAD WEB Y DESPLIEGUE

- Aplica controles contra inyección, XSS, CSRF, acceso indebido a objetos, asignación masiva y SSRF según las funcionalidades existentes.
- Configura CSP y las demás cabeceras pertinentes. Habilita HSTS después de verificar HTTPS.
- Restringe CORS a los orígenes necesarios.
- Impide que CDN, navegador, service worker o caché del framework almacenen respuestas con datos privados de forma insegura.
- Gestiona secretos por entorno y entrega un .env.example únicamente con valores ficticios.
- Revisa dependencias y configura análisis de vulnerabilidades y detección de secretos en CI.
- Verifica las condiciones actuales de Vercel Hobby y no asumas que permite el uso operativo de la cooperativa.
- Evalúa Cloudflare DNS por separado de su proxy. Si propones el proxy, justifica su compatibilidad con Vercel, TLS, caché, IP del cliente y protección contra acceso directo al origen.
- Si se utiliza Cloudflare como proxy, configura TLS Full (strict) y verifica que los controles relevantes no puedan eludirse por otro dominio.
- No presentes WAF, CAPTCHA o CDN como sustitutos de autorización y validación.

## 8. AUDITORÍA

Registra autenticaciones relevantes, accesos denegados, cambios de roles, exportaciones, cambios de reglas, aprobaciones, pagos y reversos.

Incluye actor, acción, registro afectado, fecha UTC, resultado, motivo cuando corresponda e identificador de correlación.

No registres contraseñas, tokens, cadenas de conexión ni expedientes completos.

Impide que el usuario de aplicación modifique o borre la auditoría y evalúa una copia independiente con detección de alteraciones. No llames “inmutable” a un registro que un administrador de base de datos todavía puede cambiar.

## 9. RESPALDOS Y RECUPERACIÓN

- Implementa respaldos cifrados e independientes del proyecto de Neon.
- Incluye base de datos y archivos adjuntos.
- No consideres una rama de Neon, el historial de Git ni la ventana de recuperación del proveedor como única copia.
- Define frecuencia, retención, responsables y alertas de fallos.
- Propón RPO —pérdida máxima de datos aceptable— y RTO —tiempo máximo de recuperación— según el volumen de operaciones. Diferencia objetivos propuestos de resultados demostrados.
- Diseña un mecanismo de ejecución compatible con las cuotas gratuitas y documenta cualquier servicio adicional necesario.
- Restaura una copia en un entorno aislado y verifica integridad, conteos, relaciones y conciliación de movimientos y saldos.
- Documenta también la recuperación de claves de cifrado.
- No declares un respaldo operativo solo porque se generó un archivo.

## 10. FORMATOS DOCUMENTALES

Crea plantillas adaptadas al proyecto con estos campos mínimos:

A. Inventario y tratamiento de datos:
dato, finalidad, clasificación, origen, ubicación, acceso, proveedor, fundamento del tratamiento pendiente de validar, retención y eliminación.

B. Matriz de permisos:
rol, recurso, acción, alcance, restricciones y aprobaciones.

C. Matriz de riesgos:
activo, amenaza, vulnerabilidad, probabilidad, impacto, control, responsable y riesgo residual.

D. Aviso de privacidad:
responsable, datos tratados, finalidades, destinatarios, proveedores, transferencias, conservación y canal de solicitudes. Marca lo que requiere revisión legal.

E. Registro de accesos:
usuario, rol, autorización, fecha de alta, revisión y revocación.

F. Plan de respaldo:
contenido, destino, cifrado, frecuencia, retención, RPO/RTO, responsable y última restauración probada.

G. Registro de incidentes:
detección, alcance, datos afectados, contención, evidencias, recuperación, comunicaciones y acciones correctivas.

H. Evaluación de proveedores:
servicio, datos compartidos, región, condiciones contractuales, límites, recuperación, salida y responsabilidades.

I. Matriz de verificación:
referencia, requisito, implementación, evidencia, prueba, resultado y pendiente.

Investiga la aplicabilidad de las normas de CONSUCOOP y otras obligaciones hondureñas con fuentes oficiales. No inventes plazos legales, autorizaciones ni requisitos de consentimiento.

## 11. PRUEBAS Y ENTREGA

Ejecuta pruebas significativas de:
- Acceso no autenticado y acceso entre socios.
- Escalamiento de privilegios y revocación de sesiones.
- Manipulación de montos, pagos repetidos y solicitudes concurrentes.
- Acceso a documentos y exportaciones.
- Aislamiento de caché y, si existe, RLS con pooling.
- Restauración de respaldos y conciliación financiera.

Entrega:
1. Diagnóstico priorizado.
2. Cambios implementados y migraciones.
3. Pruebas ejecutadas y resultados.
4. Documentación y formatos.
5. Configuraciones manuales pendientes.
6. Limitaciones de los planes gratuitos y costos que podrían ser necesarios.
7. Bloqueantes pendientes antes de utilizar datos reales.

No te limites a recomendaciones: implementa lo comprobable en el repositorio. No ejecutes cambios destructivos sobre producción. Si falta acceso a un servicio, prepara la configuración y señala con precisión lo que no pudo verificarse.

No declares el sistema “seguro” o “listo para producción” únicamente porque compila o porque pasan unas pruebas.
