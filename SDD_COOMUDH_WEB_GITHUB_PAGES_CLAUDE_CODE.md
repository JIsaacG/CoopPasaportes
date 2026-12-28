# coopasaportes — Plan de trabajo y SDD para Claude Code

**Documento:** especificación funcional y técnica, plan de implementación y criterios de aceptación.  
**Versión:** 2.0 — aplicación web de prueba en GitHub Pages y datos en GitHub.  
**Fecha:** 16 de octubre de 2026.  
**Contexto de diseño:** cooperativa hondureña de afiliación controlada, con aportaciones y créditos normales, rápidos y navideños. El usuario requiere una aplicación web que pueda probarse temporalmente en GitHub Pages y conserve sus datos en un repositorio.  
**Objetivo:** construir un sistema interno sencillo, confiable y fácil de operar para la gerente, con expediente único por afiliado y preservación verificable de los datos.

> Este documento especifica el sistema que se debe construir. No describe funciones ya implementadas. Las tasas, límites y políticas de coopasaportes no fueron proporcionados: deben registrarse como configuración pendiente, nunca inventarse como condiciones reales.
>
> **Decisión de arquitectura:** interfaz estática en GitHub Pages + una API mínima alojada fuera de Pages + repositorio privado como persistencia compartida del piloto. GitHub Pages no ejecuta el backend. La fase en Pages utilizará personas, documentos y movimientos ficticios, sin operaciones de dinero real. Para operar la cooperativa con información real, migrar a un alojamiento apropiado y a la persistencia de producción descrita en la sección 13. La documentación oficial de Pages limita su uso para negocios transaccionales y transacciones sensibles [G2].

---

## 0. Instrucción principal para Claude Code

Actúa como arquitecto e implementador de software administrativo financiero. Lee este documento completo antes de modificar código y úsalo como especificación del proyecto coopasaportes.

### Mandato de implementación

1. Inspecciona el repositorio, sus instrucciones `AGENTS.md`, su arquitectura, dependencias, pruebas y forma de despliegue. Si ya existe una base funcional, conserva el stack y adapta esta especificación sin reescribir innecesariamente.
2. Si el repositorio está vacío, implementa una aplicación web estática con React, TypeScript y Vite, una API mínima de comandos y un adaptador GitHub para persistir en una rama privada de datos. La API se ejecuta en un servicio aparte; no intentes desplegar Django, PostgreSQL o funciones de servidor dentro de GitHub Pages.
3. Implementa funcionalidades completas: interfaz, validaciones del servidor, persistencia, permisos, asientos, auditoría, pruebas y documentación de operación. No presentes pantallas con datos simulados como si fueran módulos terminados.
4. Prioriza, en este orden: persistencia compartida real en GitHub, integridad de datos, motor financiero, respaldo y recuperación, expedientes, aportaciones, créditos, cobros y claridad de la interfaz.
5. Usa exclusivamente aritmética decimal para dinero y tasas, con una biblioteca mantenida como `decimal.js` y versiones fijadas. El mismo paquete de dominio puede usarse para previsualizar, pero la API revalida y recalcula cada comando; el navegador no decide el saldo definitivo.
6. No actives productos financieros sin una versión de condiciones aprobada. Los valores de demostración solo pertenecen al entorno de desarrollo y a las pruebas.
7. Nunca borres operaciones financieras confirmadas. Corrige mediante reversos y operaciones compensatorias con motivo y autorización.
8. No consideres terminado el módulo de respaldo hasta recuperar una copia independiente del repositorio de datos en un entorno aislado y verificar saldos, documentos y acceso a la aplicación. No confundas historial Git con protección frente a la pérdida de la cuenta o del repositorio.
9. Trabaja por fases y entrega evidencias de cada criterio de aceptación. Mantén una lista de tareas con estados reales y documenta bloqueos concretos.
10. Usa un único frontend y una única API pequeña; no implementes microservicios adicionales, aplicaciones móviles nativas, multitenencia, inteligencia artificial ni conectores bancarios. Mantén todo el código del proyecto y los datos de prueba en GitHub, con secretos fuera de los archivos versionados.
11. No ejecutes restauraciones sobre producción, importaciones definitivas de datos reales ni cambios destructivos como parte de una demostración. Prepara primero el resultado, la evidencia y el procedimiento de ejecución.
12. Si falta una política de negocio, implementa su campo, validación y estado «Pendiente de configurar». Continúa con el trabajo independiente y concentra las decisiones pendientes para la gerente.

### Resultado que se espera

Una aplicación web de prueba en la que la gerente pueda buscar a una persona ficticia, revisar su expediente, ver sus aportaciones y créditos de prueba, registrar movimientos, cerrar el navegador y recuperar la información desde otra computadora. Cada operación confirmada debe quedar en el repositorio y mostrar una referencia verificable. La migración posterior permitirá operar con datos reales fuera de Pages.

---

## 1. Objetivo, principios y límites

### 1.1 Problema que resolverá

coopasaportes necesita sustituir controles dispersos por un registro único de afiliados y movimientos. El sistema debe evitar duplicidad de personas, pérdida de datos, cálculos distintos entre pantallas, cobros sin desglose y modificaciones de saldos sin explicación.

### 1.2 Principios obligatorios

- **Una persona, un expediente:** aportante y prestatario son condiciones del mismo afiliado; no son registros independientes.
- **Afiliación controlada:** solo el personal autorizado registra y activa afiliados. No existe registro público.
- **Reglas configurables:** las condiciones aprobadas se guardan por versión y acompañan a cada préstamo.
- **Saldos explicables:** todo saldo procede de movimientos trazables; nadie escribe manualmente un saldo final en una casilla.
- **Dinero real separado de proyecciones:** una cuota esperada, una simulación y un crédito aprobado sin desembolso no representan efectivo recibido o entregado.
- **Historial conservado:** retirados, créditos pagados y recibos reversados continúan consultables.
- **Respaldo recuperable:** una descarga de Excel o una copia en el mismo disco no sustituyen la estrategia de recuperación.
- **Operación simple:** formularios cortos, nombres claros, búsqueda rápida y confirmaciones con el efecto monetario visible.
- **Web temporal compatible con Pages:** el frontend se publica como archivos estáticos. Las escrituras compartidas se realizan por API hacia GitHub; no se simulan mediante `localStorage`.
- **Pruebas sin datos personales reales:** indicador permanente de entorno de prueba y documentos con marca «MUESTRA». La prueba conserva flujos reales de software, pero no ejecuta créditos ni cobros reales.

### 1.3 Interpretación de «número de personas cerrado»

Se interpreta como un padrón de afiliados administrado por coopasaportes. Debe existir un parámetro opcional `max_active_members`, sin fijar un número que no fue indicado.

El sistema permitirá altas autorizadas, bajas, suspensión y reactivación conforme a las políticas aprobadas. La existencia de un padrón cerrado no se interpreta como autorización para imponer cualquier restricción estatutaria. El cupo, si se utiliza, deberá respaldarse en las reglas internas aplicables.

### 1.4 Alcance de la primera versión

| Área | Incluido en la primera versión | Ampliación posterior |
|---|---|---|
| Afiliados | Expediente, documentos, búsqueda, estados e historial | Portal de consulta del afiliado |
| Aportaciones | Ordinarias, obligaciones esperadas, cobros parciales, ajustes y devoluciones autorizadas | Otras clases aprobadas y rendimientos |
| Créditos | Normal, rápido y navideño mediante productos configurables | Refinanciamientos complejos y tasas variables |
| Amortización | Cuota nivelada, capital constante y pago único | Interés plano si coopasaportes lo utiliza y valida su tratamiento |
| Cobros | Parciales, abonos a capital, cancelación anticipada y recibos | Pasarela de pago y aplicación automática desde bancos |
| Control financiero | Auxiliar de doble partida, caja/bancos, gastos básicos, cierres y conciliación | Contabilidad general completa e integración con el contador |
| Gestión | Reportes, cartera vencida, alertas internas y documentos PDF | Avisos por correo o WhatsApp con autorización |
| Preservación | Cada comando confirmado en Git, historial, copia independiente y restauración probada | PostgreSQL con recuperación continua para operación real |
| Seguridad | Usuarios internos, permisos, MFA privilegiado y bitácora | Inicio de sesión corporativo |

No incluir inicialmente ahorro a la vista, captación pública, tarjetas, reparto automático de excedentes, procesos electorales ni una plataforma bancaria completa. Si coopasaportes ya tiene alguna de estas operaciones, registrarla como ampliación explícita y evaluar si resulta necesaria antes de la puesta en producción.

---

## 2. Supuestos y decisiones que deben confirmarse

Estos puntos permiten desarrollar el sistema; los marcados como «Producción» deben resolverse antes de operar con dinero real.

| Tema | Propuesta de diseño | Confirmación necesaria |
|---|---|---|
| País, moneda y calendario | Honduras, lempiras `HNL`, zona `America/Tegucigalpa` | Confirmar antes de producción |
| Prueba temporal | Frontend en GitHub Pages, datos ficticios en GitHub, API pequeña externa | Repositorio, propietario, plan y destino de la API |
| Organización | Una cooperativa y un padrón interno | Confirmar denominación legal y datos institucionales |
| Cantidad de afiliados | Cupo opcional configurable | Cantidad actual y existencia de máximo estatutario |
| Usuarios | Gerente; operador si existe; consulta para auditoría | Personas autorizadas y responsabilidades |
| Aportación ordinaria | Monto y frecuencia configurables por vigencia | Producción: monto, obligatoriedad y excepciones |
| Préstamos | Tres productos inicialmente desactivados | Producción: reglamento de cada producto |
| Tasas y mora | Sin valores reales precargados | Producción: tasas, bases, límites y orden de cobro |
| Garantías | Aportaciones pignoradas y/o avales, si procede | Producción: documentos y condiciones válidas |
| Contabilidad | Auxiliar operativo conciliable | Producción: catálogo y criterios revisados por el contador |
| Datos históricos | Importación por lotes con fecha de corte | Producción: fuente, calidad y aprobación de saldos |
| Infraestructura del piloto | Sitio estático y API externa; rama de datos privada y no publicada | Comprobar permisos, cuotas y despliegue |
| Infraestructura real | Frontend fuera de Pages, API y PostgreSQL | Migración previa a usar datos o dinero reales |
| Respaldos del piloto | Commit por operación; copia independiente automática con objetivo de 15 minutos | Verificar frecuencia efectiva y recuperación, sin prometer SLA de GitHub Actions |
| Respaldos de producción | Objetivo RPO de 15 minutos y RTO de 4 horas | Costo, responsable y prueba sobre la infraestructura elegida |

No exigir estas respuestas para crear el esquema, las pantallas, el simulador y las pruebas. Sí impedir un desembolso real si faltan condiciones esenciales.

---

## 3. Roles, permisos y autorizaciones

### 3.1 Roles

| Acción | Gerente | Operador/caja | Consulta/auditoría | Administración técnica |
|---|---|---|---|---|
| Consultar expedientes | Sí | Según permiso | Según alcance asignado | Sin acceso financiero por defecto |
| Registrar y actualizar datos | Sí | Sí, con permiso | No | No por defecto |
| Activar/suspender afiliados | Sí | Proponer | No | No |
| Registrar aportaciones y cobros | Sí | Sí | No | No |
| Crear solicitud y simulación | Sí | Sí | No | No |
| Aprobar/rechazar créditos | Dentro de sus atribuciones | No | No | No |
| Desembolsar | Con permiso y condiciones vigentes | Solo si se le habilita | No | No |
| Reversar movimientos | Con motivo y autorización | Solicitar | No | No |
| Modificar políticas | Crear/aprobar versión según atribución | No | Lectura autorizada | No por ser técnico |
| Ver reportes y exportar | Sí | Limitado | Sí, según permiso | No por defecto |
| Gestionar usuarios | Si se le asigna | No | No | Sí, sin otorgarse permisos financieros unilateralmente |
| Consultar salud de respaldos | Sí | Indicador general | Lectura autorizada | Sí |
| Ejecutar recuperación | Solicitar y validar saldos | No | Presenciar/ver acta | Ejecución técnica controlada |

Los roles se implementan mediante permisos de la API por acción. Ocultar botones no es un control de acceso suficiente. El frontend de Pages no contiene un mecanismo para saltarse la API y escribir directamente con una credencial compartida. La gerente puede usar la aplicación sin editar archivos ni hacer commits manuales.

### 3.2 Modalidad de autorización

- Permitir operación con una sola gerente autorizada, si esa es la estructura real.
- Ofrecer doble aprobación configurable para montos altos, excepciones, devoluciones, condonaciones y reversos.
- Cuando la doble aprobación esté activa, dos roles en la misma cuenta no equivalen a dos personas aprobadoras.
- Un administrador técnico no puede otorgarse capacidad de aprobar créditos sin autorización del responsable de coopasaportes.
- Una gerente que también sea afiliada conserva su expediente y su cuenta de acceso separados; sus propias solicitudes siguen la regla de conflicto de interés configurada.
- Para operaciones sobre su propio crédito, definir otro aprobador habilitado cuando las reglas de gobierno de coopasaportes lo exijan. No inventar un aprobador ni aprobar silenciosamente.
- Toda excepción registra regla, valor permitido, valor solicitado, motivo, aprobador y documento de respaldo.

### 3.3 Clasificación de errores

- **Bloqueo de integridad:** identidad duplicada, monto inválido, doble aplicación de recibo, asiento descuadrado o saldo insuficiente. No puede exceptuarse.
- **Regla de negocio:** antigüedad, tope o garantía. Solo admite excepción cuando esa regla esté marcada como exceptuable y exista atribución para aprobarla.
- **Información faltante:** mostrar qué falta y permitir guardar un borrador sin desembolsar.

---

## 4. Navegación e interfaz

### 4.1 Menú principal

1. **Inicio:** resumen operativo y alertas.
2. **Afiliados:** padrón y expedientes.
3. **Aportaciones:** pendientes, cobros e historial.
4. **Créditos:** solicitudes, simulador, aprobados, activos y vencidos.
5. **Caja y bancos:** ingresos, egresos, transferencias, conciliación y cierre.
6. **Reportes:** estados de cuenta, cartera y exportaciones.
7. **Configuración:** políticas, productos, usuarios, bitácora y respaldos.

### 4.2 Pantalla de inicio para la gerente

- Afiliados activos.
- Aportaciones efectivamente recibidas en el período.
- Aportaciones esperadas y pendientes, en indicadores separados.
- Capital pendiente de créditos desembolsados.
- Capital vencido, intereses devengados pendientes y mora, por separado.
- Cobros del día y del mes.
- Créditos próximos a vencer y solicitudes pendientes.
- Saldos contables de caja y de cada cuenta bancaria; indicar si están conciliados.
- Último respaldo externo confirmado, punto recuperable conocido y última prueba de restauración.

No mostrar como ingreso el capital de un préstamo cobrado; no sumar aportaciones al resultado por intereses. Los indicadores deben tener fecha de corte y abrir su detalle.

### 4.3 Reglas de usabilidad

- Español claro, fechas legibles y valores como `L 10,000.00`.
- Búsqueda por nombre, identidad, RTN y código de afiliado, según permisos.
- En cada movimiento: afiliado, concepto, fecha, monto, cuenta, desglose y efecto antes de confirmar.
- Después de confirmar: número de recibo, saldo resultante y opción de descargar/imprimir.
- Desactivar el botón durante el envío, con idempotencia también en el servidor.
- Formularios con teclado, validaciones junto al campo, etiquetas accesibles y contraste suficiente.
- Tablas utilizables en computadora y adaptación a móvil; no exigir una aplicación nativa.
- Los avisos de respaldo fallido permanecen visibles hasta que exista evidencia de recuperación del servicio.

---

## 5. Expediente único del afiliado

### 5.1 Datos

| Grupo | Campos |
|---|---|
| Identificación | Código interno automático, nombres, apellidos, nombre completo, tipo y número de documento, RTN |
| Datos generales | Fecha de nacimiento, nacionalidad, ocupación; otros solo si son necesarios para la operación |
| Contacto | Dirección detallada, departamento/municipio, teléfono principal, teléfono alterno y correo |
| Afiliación | Fecha de solicitud, ingreso y aprobación; número de acta/resolución; estado y motivo de cambio |
| Trabajo y capacidad de pago | Lugar de trabajo, modalidad de ingresos, ingreso declarado y deducciones, únicamente cuando una regla de crédito los requiera |
| Referencias | Contacto de emergencia o referencia y relación; no se convierte automáticamente en aval |
| Beneficiarios | Opcionales según estatutos: nombre, documento, parentesco y porcentaje; la suma debe ser 100 % cuando se use distribución porcentual |
| Documentación | Identidad, RTN, solicitud de ingreso, constancias, autorizaciones y documentos de crédito |
| Control | Usuario creador, fechas, última actualización, revisión de expediente y observaciones internas |

Guardar identidad, RTN y teléfonos como texto para conservar ceros y formatos. Usar normalización para buscar y detectar duplicados, conservando la presentación original. No asumir que todo documento es una identidad hondureña ni aplicar validaciones de DNI a pasaportes.

### 5.2 Obligatoriedad y calidad

- Permitir borradores incompletos.
- Para activar un expediente ordinario exigir nombre, identificación, RTN, dirección, teléfono y correo, conforme a la política de documentación aprobada.
- En operación real, si una persona no tiene correo o un dato no está disponible, permitir «No dispone/Pendiente» con motivo y autorización cuando la política lo admita. No suplir un dato real faltante con correos falsos o identidades inventadas. En el piloto de Pages, usar exclusivamente fixtures sintéticos identificados como tales, separados de cualquier futura base real.
- El crédito puede exigir datos adicionales; la validación depende del producto y de su versión.
- Identificación única por tipo/documento normalizado. RTN único cuando exista y aplique; no permitir duplicidad silenciosa.
- Para datos importados incompletos, mostrar una alerta de regularización y su procedencia.
- Identidad o RTN corregidos deben conservar historial restringido; nunca crear otro afiliado para resolver un error de digitación.

### 5.3 Vista de perfil

Encabezado con nombre, código, estado y datos de contacto. Resumen monetario separado:

- Aportaciones acumuladas confirmadas.
- Aportaciones comprometidas como garantía.
- Monto potencialmente disponible para devolución, sujeto a política y aprobación.
- Aportaciones ordinarias pendientes.
- Número de créditos activos y exposición total.
- Capital pendiente, intereses devengados, mora y gastos pendientes.
- Próxima cuota y vencimiento final de cada crédito.

Pestañas: **Resumen**, **Datos personales**, **Aportaciones**, **Créditos**, **Documentos** e **Historial**.

Una línea de tiempo debe permitir reconstruir ingresos, cobros, solicitudes, aprobaciones, desembolsos, reversos, cambios de datos y cierres. Los campos sensibles solo aparecen a quien tenga permiso.

### 5.4 Estados y bajas

Estados de afiliación: `BORRADOR`, `ACTIVO`, `SUSPENDIDO`, `RETIRO_EN_TRAMITE`, `RETIRADO` y `FALLECIDO`.

No borrar el expediente ni sus movimientos por retiro o fallecimiento. Bloquear nuevas operaciones crediticias según política, pero permitir cobros, consultas y trámites autorizados. Una baja administrativa no cancela una deuda ni devuelve automáticamente aportaciones.

---

## 6. Módulo de aportaciones

### 6.1 Conceptos

Separar tres elementos:

1. **Obligación esperada:** monto que el afiliado debería aportar en un período.
2. **Movimiento confirmado:** dinero recibido y aplicado a aportaciones.
3. **Saldo de aportaciones:** movimientos de aumento menos devoluciones y reversos válidos.

Generar una obligación mensual no aumenta caja ni el capital aportado. Las aportaciones no son ingresos por intereses ni se deben presentar automáticamente como ahorro disponible a la vista.

### 6.2 Tipos

- **Ordinarias:** disponibles en el MVP con monto/frecuencia configurables.
- **Extraordinarias:** habilitar solo cuando exista la autorización y clasificación correspondiente; conservar documento y finalidad.
- **Otros aportes aprobados:** no crear una categoría ambigua para mezclar donaciones, ahorro y aportaciones. Cada concepto requiere cuenta y tratamiento aprobado.

### 6.3 Configuración

| Parámetro | Regla |
|---|---|
| Monto ordinario | Decimal positivo, por vigencia; puede haber excepción individual documentada |
| Frecuencia | Mensual inicialmente; otras frecuencias solo cuando estén implementadas y probadas |
| Fecha de inicio | Individual por afiliado y regla de ingreso durante un período |
| Vencimiento | Día o fin de mes y tratamiento de días inexistentes |
| Suspensión/retiro | Definir desde qué fecha deja de generarse obligación |
| Pagos parciales | Habilitados; mantienen saldo pendiente por obligación |
| Pagos adelantados | Asignación visible a períodos futuros autorizados |
| Imputación | Período seleccionado o más antiguo pendiente, según política |
| Monto adicional | Mantener como aportación adicional o asignar a futuro, con opción explícita |
| Mora en aportaciones | Desactivada hasta confirmar que corresponde y su tratamiento |
| Devolución | Solicitud, elegibilidad, revisión de garantías, autorización y salida real de fondos |

### 6.4 Flujo de registro

1. Buscar afiliado y abrir «Registrar aportación».
2. Seleccionar período(s), tipo y monto.
3. Indicar medio: efectivo, depósito, transferencia u otro aprobado.
4. Seleccionar caja o banco y referencia externa cuando exista.
5. Adjuntar comprobante si aplica.
6. Mostrar distribución entre obligaciones y saldo posterior.
7. Confirmar mediante el comando financiero coherente del adaptador activo: un commit de datos en el piloto o una transacción PostgreSQL en producción, siempre con recibo, asiento y auditoría.

Dos cobros parciales del mismo período son válidos. Lo que debe ser único es la obligación generada para `afiliado + concepto + período + regla aplicable`, no el recibo de cobro del período.

### 6.5 Ejemplo de aceptación

Con una obligación ficticia de L 500.00:

- El sistema genera L 500.00 esperados y L 0.00 recibidos.
- Un pago de L 200.00 deja L 300.00 pendientes.
- Otro pago de L 300.00 completa el período.
- El saldo aportado aumenta exactamente L 500.00 y existen dos recibos.
- Reintentar uno de esos cobros con la misma clave de idempotencia no duplica el saldo.

### 6.6 Garantías y devoluciones

- Identificar el monto pignorado por cada préstamo y el saldo libre después de todos los compromisos vigentes.
- La misma aportación no puede respaldar múltiples créditos por encima del límite autorizado.
- Una garantía sobre aportaciones no significa que el préstamo ya fue pagado.
- La devolución exige verificar créditos, avales, otras retenciones y condiciones estatutarias.
- Si se autoriza compensar aportaciones con deuda, registrar una operación específica con ambos efectos y su autorización. No descontar silenciosamente un saldo contra otro.
- La liberación de garantía ocurre por evento verificable y se conserva en el historial.

---

## 7. Productos de crédito y reglas configurables

### 7.1 Productos iniciales

| Producto | Comportamiento previsto | Aspectos que coopasaportes debe definir |
|---|---|---|
| Normal | Préstamo amortizable por cuotas | Montos, plazo, frecuencia, tasa, garantía y atribuciones |
| Rápido | Préstamo de tramitación simplificada y plazo corto | Qué requisitos se simplifican, límites, plazo y convivencia con otros préstamos |
| Navideño | Producto por campaña; puede vencer en fecha fija o tener cuotas | Año/campaña, ventana de solicitud, fecha final, forma de pago y condiciones |

«Rápido» no equivale a aprobación automática ni a una categoría regulatoria particular. «Navideño» no significa necesariamente pago único: la gerente seleccionará el comportamiento que corresponda a sus reglas.

### 7.2 Configuración por producto y versión

| Grupo | Parámetros |
|---|---|
| Identidad | Código, nombre, descripción, activo/inactivo y vigencia |
| Monto | Mínimo, máximo, moneda y múltiplos permitidos si aplica |
| Plazo | Número mínimo/máximo de cuotas o fecha de vencimiento fija |
| Calendario | Mensual, quincenal o pago único; primera fecha y regla de fin de mes |
| Interés | Tasa nominal anual, base de cálculo, método de amortización y regla posterior al vencimiento |
| Mora | Activada, tasa, base, días de gracia, inicio, tope y concurrencia con interés ordinario |
| Cargos | Tipo fijo/porcentual, base, momento de exigibilidad, cuenta y documento de autorización |
| Elegibilidad | Estado del afiliado, antigüedad, aportaciones al día, documentación y capacidad de pago si se usa |
| Exposición | Máximo de créditos activos, límite por producto y límite total por afiliado |
| Garantías | Porcentaje/monto pignorado, avales permitidos y documentación |
| Aprobación | Rol/órgano por monto; doble aprobación y reglas de excepción |
| Abonos | Pago parcial, abono a capital, reducir plazo o reducir cuota |
| Liquidación | Política de cancelación anticipada y cargos permitidos, si existen |
| Campaña | Año, apertura, cierre de solicitudes y vencimiento final del navideño |
| Documentos | Requisitos de solicitud, aprobación, contrato, desembolso y cancelación |

### 7.3 Reglas generales

- No desembolsar a un expediente sin activar o con bloqueo vigente.
- Revalidar elegibilidad al solicitar, aprobar y desembolsar; una aprobación anterior no elimina controles posteriores.
- Medir exposición con créditos desembolsados y, cuando la política lo requiera, aprobaciones reservadas no vencidas.
- Registrar una reserva explícita de cupo/garantía con vencimiento para no comprometer los mismos recursos varias veces.
- Los límites por afiliado consideran todos sus productos activos; distinguir capital, mora y compromiso como aval.
- Aportaciones acumuladas no son sinónimo de liquidez disponible para desembolsar.
- Una regla de capacidad de pago solo puede evaluarse si existen los datos requeridos. Si están ausentes, mostrar «No evaluable» y bloquear o enviar a revisión conforme a la política.
- El simulador presenta costo proyectado, total a pagar, cargos y monto neto a recibir.
- Un crédito sin interés es válido si la política lo permite; no confundir tasa cero con tasa pendiente.
- No registrar una comisión, seguro, impuesto ni penalidad que no haya sido configurado y autorizado.
- La solicitud rechazada no genera deuda. La aprobación no genera salida de fondos.
- En el MVP cada préstamo se desembolsa una sola vez. Desembolsos parciales son una ampliación futura.

### 7.4 Versionamiento

Las políticas siguen `BORRADOR → APROBADA → ACTIVA → RETIRADA`.

Una versión aprobada es inmutable. Para modificar condiciones se crea otra versión con vigencia futura y documento de aprobación. Impedir vigencias solapadas ambiguas para el mismo producto.

Al aprobar un préstamo, guardar una copia inmutable de:

- Versión de producto y de política.
- Principal, tasas, bases, método, calendario, mora, cargos y orden de imputación.
- Garantías, excepciones y aprobadores.
- Versión del algoritmo y huella del cronograma aprobado.
- Condiciones de prepago y de interés después del vencimiento.

Cambiar la tasa general no modifica préstamos existentes. Si se cambia una condición material o fecha de desembolso y afecta cálculos, generar nueva simulación y solicitar la aprobación que corresponda antes del desembolso.

### 7.5 Ejemplo de configuración estructural

Este ejemplo es intencionalmente incompleto y **no permite desembolsos**:

```json
{
  "product_code": "NORMAL",
  "status": "DRAFT",
  "currency": "HNL",
  "annual_nominal_rate": null,
  "minimum_principal": null,
  "maximum_principal": null,
  "maximum_installments": null,
  "repayment_frequency": "MONTHLY",
  "amortization_method": "LEVEL_PAYMENT",
  "interest_basis": "PERIODIC_PRORATA",
  "late_interest": {
    "enabled": false,
    "annual_nominal_rate": null,
    "basis": "OVERDUE_PRINCIPAL_ACT_365",
    "grace_days": null,
    "allow_concurrent_ordinary_interest": false
  },
  "extra_payment_strategy": "REDUCE_TERM",
  "required_documents": [],
  "approval_reference": null
}
```

Al activar, exigir valores para todos los campos que necesita el producto. Validar incompatibilidades y utilizar un esquema tipado; no ejecutar expresiones arbitrarias escritas por un administrador.

---

## 8. Motor financiero y amortizaciones

### 8.1 Unidad monetaria y precisión

- Moneda inicial: `HNL`, importes visibles y contabilizados con dos decimales.
- Precisión interna recomendada: al menos 28 dígitos decimales; tasas con suficiente escala.
- Redondeo monetario: `ROUND_HALF_UP`, documentado y consistente.
- API/formularios: enviar importes como cadenas decimales, por ejemplo `"10000.00"`.
- La entrada `12 %` nominal anual se normaliza como `0.12`; no como `12` ni `0.012`.
- Nunca hacer que la suma de capital pagado exceda el principal por un ajuste de centavos.
- Conservar una acumulación de alta precisión por préstamo, componente y ventana contractual de liquidación. Contabilizar la diferencia entre el acumulado redondeado y lo ya contabilizado en esa misma ventana. Al cerrarla, fijar el redondeo contractual; no arrastrar fracciones entre cuotas si la política redondea interés por cuota. Así, ejecutar un mes en varios días produce el mismo total que calcularlo junto y conserva los resultados de referencia. Redondear cada día o cada segmento de manera independiente produciría deriva.

### 8.2 Tasas admitidas inicialmente

Usar como dato canónico la **tasa nominal anual**, con base de cálculo explícita.

Si la interfaz permite capturar una tasa nominal mensual, convertir por `tasa_nominal_anual = tasa_nominal_mensual × 12` y mostrar ambas unidades. Esta equivalencia nominal no convierte la tasa en efectiva anual.

No aceptar «tasa efectiva anual» ni publicitar una TAE/costo regulatorio sin implementar y validar el cálculo correspondiente. Mostrar «tasa nominal», costo total proyectado y cargos de manera clara.

### 8.3 Bases de cálculo

El motor comparte una fórmula por tramos, pero solo permite combinaciones probadas:

| Base | Factor de interés de un intervalo | Uso |
|---|---|---|
| `PERIODIC_PRORATA` | `q = r_anual / m` para un período completo; el tramo parcial se multiplica por `días_tramo / días_período_referencia` | Cuotas mensuales (`m = 12`) o quincenales (`m = 24`) |
| `ACT_365_FIXED` | `q = r_anual × días_reales / 365` | Fechas irregulares, cuotas o pago único |

En ambas bases el interés del tramo es `principal_elegible_del_tramo × factor_del_tramo`. Dividir el cálculo cada vez que cambia capital, elegibilidad, ventana de devengo o fecha de corte. No capitalizar intereses impagos.

En `PERIODIC_PRORATA`, las ventanas del calendario contractual se conservan aun cuando exista un prepago. Un primer período incompleto se prorratea contra su ventana de referencia. Si una configuración de primera fecha no puede asignarse inequívocamente a esas ventanas, rechazarla y exigir corregir el calendario o usar `ACT_365_FIXED`.

**No mezclar bases:** una tasa mensual proporcional por período y un devengo diario anual/365 producen resultados distintos. La base queda visible en la simulación, el contrato, el préstamo y las pruebas.

### 8.4 Cuota nivelada: método francés

Para períodos iguales, con `P` como principal, `i` como tasa del período y `n` cuotas:

```text
C = P × i / (1 - (1 + i)^(-n))
Si i = 0: C = P / n
Interés de cuota = saldo de capital anterior × i
Capital de cuota = cuota - interés
Saldo siguiente = saldo anterior - capital de cuota
```

Para factores distintos por fechas o primer período incompleto:

```text
D_k = producto de (1 + q_j), desde j = 1 hasta k
C = P / suma(1 / D_k), desde k = 1 hasta n
```

Esto calcula la cuota del escenario en que se paga puntualmente. Los productos matemáticos de descuento no autorizan capitalizar intereses vencidos en la operación real.

Redondear la cuota visible a centavos. En cada fila, calcular interés con la regla aprobada y capital como diferencia; ajustar la última cuota a capital restante más interés correspondiente. Rechazar una combinación donde el redondeo genere amortización negativa, cuota insuficiente o plazos inválidos.

### 8.5 Capital constante: método alemán

```text
Capital base por cuota = P / n
Interés de cuota = capital anterior × factor del período
Cuota = capital de cuota + interés
```

Redondear el capital por cuota y ajustar la última fila para que la suma sea exactamente `P`. Las cuotas generalmente disminuyen; nunca etiquetarlas como cuota fija.

### 8.6 Pago único

El capital vence en una fecha final. La política define si los intereses se pagan periódicamente o junto al capital; implementar inicialmente **capital e interés juntos al final**. Para pagos periódicos de intereses, añadir después la modalidad y sus pruebas.

Con `ACT_365_FIXED`, sin movimientos intermedios:

```text
Interés = P × r_anual × días_reales / 365
Pago final proyectado = P + interés + cargos autorizados
```

Los abonos intermedios reducen el capital desde su fecha efectiva y el interés se calcula por tramos. No calcular todo el plazo sobre el principal inicial si existieron abonos a capital.

### 8.7 Calendario

- Mensual: preservar el día ancla y, si corresponde, el carácter de fin de mes. Un ancla de fin de mes no debe transformarse permanentemente en día 28 después de febrero.
- Quincenal: dos fechas por mes, inicialmente 15 y último día; otras parejas requieren configuración validada.
- Quincenal significa 24 períodos al año; cada 14 días es otra frecuencia y queda fuera del MVP.
- Primera fecha y vencimiento deben ser posteriores al desembolso y cumplir el plazo máximo.
- Navideño: asociar a una campaña con año. No crear un crédito con vencimiento ya pasado.
- Feriados/días no laborables: política explícita de conservar o trasladar fecha. Separar fecha de vencimiento original, fecha exigible y efecto sobre devengo.
- En el MVP usar «sin traslado» hasta configurar un calendario aprobado. No descargar feriados de una fuente desconocida ni alterar cronogramas históricos.
- Guardar fechas de negocio como `DATE`; timestamps de auditoría en UTC y presentación en `America/Tegucigalpa`.

### 8.8 Convención de días y mora

- Para devengo diario usar intervalos sin solapamiento `[inicio, fin)`: un pago de capital efectivo en la fecha `fin` reduce el capital para los intervalos siguientes.
- Un pago en la fecha de vencimiento no tiene días de atraso.
- Días de atraso operativos: `max(0, fecha_corte - fecha_exigible - gracia)`.
- La base moratoria es exclusivamente capital vencido impago, neto de pagos, si esa es la regla aprobada; no el principal original ni intereses/cargos.
- Días de gracia de tipo «sin cobro» no se recuperan retroactivamente al finalizar la gracia. Si coopasaportes usa otra regla, necesita una opción explícita, aprobación y prueba; no asumirla.
- En el MVP la mora usa interés simple `ACT_365_FIXED`, sin interés sobre interés.
- Definir `ordinary_interest_scope`: todo capital pendiente o solamente capital no vencido. Si la mora está activa y no se autorizó concurrencia, excluir del interés ordinario el capital que ya integra la base moratoria; no cobrar ambos sobre el mismo tramo.
- Si se autoriza concurrencia, registrar la aprobación de esa política y mostrar el costo desglosado. No activarla por defecto.
- Definir si el interés ordinario continúa después del vencimiento final. Para base periódica con continuidad, extender las ventanas de referencia del mismo calendario únicamente para devengo, sin crear cuotas nuevas ni capitalizar intereses.
- Si la política ordena detener el devengo, respetar la fecha de detención. El proceso diario nunca inventa esta condición.

La cartera por rangos de atraso es un indicador operativo configurable; no es una clasificación prudencial oficial ni genera provisiones regulatorias automáticamente.

### 8.9 Cronograma, devengo y deuda real

Mantener separados:

1. **Cronograma original:** proyección aprobada, inmutable.
2. **Cronograma vigente:** versión posterior por abonos o cambios formalizados.
3. **Movimientos reales:** capital desembolsado y cobrado, intereses devengados/cobrados, mora y cargos.

Las cuotas futuras proyectadas no se registran como intereses ya devengados ni como ingresos cobrados. El saldo de liquidación a una fecha usa capital pendiente e importes efectivamente devengados, menos pagos/condonaciones válidos.

El proceso diario materializa devengos mediante eventos idempotentes. Antes de cobrar, liquidar o cerrar, completar el devengo hasta la fecha de negocio con bloqueo y sin duplicar intervalos.

### 8.10 Pago parcial y orden de imputación

La política ofrece un orden validado entre cargos exigibles, mora, interés ordinario devengado y capital. La gerente debe aprobar el orden real antes de activar el producto.

- Aplicar pagos a obligaciones más antiguas dentro del componente cuando corresponda.
- Conservar asignaciones por préstamo, cuota/componente, monto y recibo.
- No cobrar interés futuro no devengado por defecto.
- No saltar obligaciones vencidas para simular que el afiliado está al día.
- La interfaz permite un recibo con varias líneas: aportación y/o pagos a distintos préstamos, con distribución explícita y sin doble conteo de caja.
- Si la distribución no cubre el total, exigir resolverla antes de confirmar o registrar el excedente como saldo a favor con consentimiento explícito.
- Un saldo a favor es una obligación de la cooperativa; no es ingreso ni aportación automática.

### 8.11 Abonos extraordinarios y cancelación

Después de cubrir los componentes requeridos por la política hasta la fecha de pago, el excedente puede reducir capital.

- **Reducir plazo:** mantener la cuota objetivo y recalcular las fechas restantes hasta agotar capital.
- **Reducir cuota:** mantener el vencimiento final y recalcular cuotas futuras.
- Mostrar resultado antes de confirmar; generar nueva versión del cronograma y conservar la anterior.
- No aumentar principal ni capitalizar devengos en un abono ordinario.
- Una cancelación anticipada paga capital e importes devengados a la fecha y cargos válidos. No cobra todos los intereses futuros del cronograma.
- Si el pago supera la liquidación, bloquear el exceso o manejarlo como saldo a favor/devolución autorizada.
- Liberar garantías solo cuando se cumplan las condiciones de cancelación y no existan otros compromisos.

La reestructuración/refinanciamiento complejo queda para una fase posterior. En el MVP no permitir editar el capital o la tasa de un crédito desembolsado para resolverlo.

### 8.12 Ejemplos de referencia, solo para pruebas

**A. Cuota nivelada:** L 10,000.00, tasa nominal anual ficticia de 12 %, base periódica mensual, 12 cuotas, sin cargos, mora ni pagos anticipados.

| Cuota | Pago | Interés | Capital | Saldo |
|---|---:|---:|---:|---:|
| 1 | 888.49 | 100.00 | 788.49 | 9,211.51 |
| 2 | 888.49 | 92.12 | 796.37 | 8,415.14 |
| 3 | 888.49 | 84.15 | 804.34 | 7,610.80 |
| 4 | 888.49 | 76.11 | 812.38 | 6,798.42 |
| 5 | 888.49 | 67.98 | 820.51 | 5,977.91 |
| 6 | 888.49 | 59.78 | 828.71 | 5,149.20 |
| 7 | 888.49 | 51.49 | 837.00 | 4,312.20 |
| 8 | 888.49 | 43.12 | 845.37 | 3,466.83 |
| 9 | 888.49 | 34.67 | 853.82 | 2,613.01 |
| 10 | 888.49 | 26.13 | 862.36 | 1,750.65 |
| 11 | 888.49 | 17.51 | 870.98 | 879.67 |
| 12 | 888.47 | 8.80 | 879.67 | 0.00 |

Principal total: **L 10,000.00**. Interés total: **L 661.86**. Total de pagos: **L 10,661.86**. La última cuota absorbe el ajuste de centavos; no cambiar filas anteriores para ocultarlo.

**B. Tasa cero:** L 1,000.00 en tres cuotas: L 333.33, L 333.33 y L 333.34; interés total cero.

**C. Capital constante:** L 1,200.00 en tres períodos al 1 % por período: capital de L 400.00 y pagos de L 412.00, L 408.00 y L 404.00; interés total L 24.00.

**D. Navideño de pago único:** L 5,000.00, tasa nominal anual ficticia de 12 %, `ACT_365_FIXED`, del 16/10/2026 al 15/12/2026, sin cargos ni abonos: 60 días; interés L 98.63; pago final L 5,098.63.

Los casos A y D tienen bases diferentes. No utilizar el resultado de uno para validar el motor del otro.

---

## 9. Ciclo del crédito y documentos

### 9.1 Estados

`BORRADOR → SOLICITADO → EN_REVISION → APROBADO → DESEMBOLSADO → CANCELADO_POR_PAGO`.

Salidas adicionales: `RECHAZADO`, `DESISTIDO`, `APROBACION_VENCIDA` y `ANULADO_ANTES_DE_DESEMBOLSO`.

`AL_DIA`, `EN_GRACIA` y `EN_MORA` son condiciones de cobro calculadas a una fecha, no sustituyen el ciclo de vida. Un crédito desembolsado no vuelve a borrador.

### 9.2 Solicitud y aprobación

La solicitud incluye afiliado, producto/versión, monto, plazo o vencimiento, destino, garantía y documentos. Mostrar qué reglas cumple, incumple o no puede evaluarse.

La aprobación registra órgano/persona, atribución, monto, condiciones, fecha límite de desembolso, acta y excepciones. No constituye un desembolso ni un cobro.

### 9.3 Desembolso

- Revalidar cupos, garantías, documentación, autorización, disponibilidad y salud de protección de datos.
- Verificar coincidencia con las condiciones aprobadas y que no haya desembolso anterior.
- Mostrar principal, deducciones autorizadas y monto neto entregado.
- En el MVP evitar financiar cargos dentro del principal; si se retienen cargos, separarlos y explicar el efectivo neto.
- Confirmar una única operación con asiento, cronograma final, comprobante, auditoría y actualización de reservas.
- Las transferencias se registran con evidencia y referencia; el sistema no envía dinero al banco en esta versión.

### 9.4 Documentos generados

- Solicitud y resolución de crédito.
- Resumen de condiciones y tabla de amortización.
- Comprobante de desembolso.
- Recibo de cobro con componentes.
- Estado de cuenta del afiliado.
- Constancia de cancelación y liberación de garantía cuando proceda.

Plantillas configurables en logo, nombre legal, RTN institucional, dirección y firmantes. Los contratos y pagarés requieren texto aprobado por coopasaportes; no generar cláusulas legales improvisadas. Una imagen de firma no debe presentarse como firma electrónica certificada.

Los PDF se generan con datos confirmados. Un error de generación del PDF no duplica ni revierte el cobro: registrar tarea reintentable y permitir descargar el mismo recibo después.

---

## 10. Movimientos, integridad y auxiliar financiero

### 10.1 Fuente de verdad

Los eventos financieros confirmados y sus asientos constituyen el registro base. Los saldos y reportes son proyecciones conciliables de esos eventos. Se permiten tablas de saldos para rendimiento, con versión y actualización atómica, nunca editables directamente.

Usar doble partida en el auxiliar para detectar desbalances. La clasificación contable y el momento de reconocimiento se validan con el contador de coopasaportes. Este auxiliar no implica que ya exista un sistema de estados financieros regulatorios completos.

### 10.2 Catálogo mínimo propuesto

- Caja y bancos, por cuenta.
- Cartera de créditos, con auxiliares por producto y préstamo.
- Intereses ordinarios por cobrar e ingreso por intereses.
- Mora/cargos por cobrar y sus cuentas de contrapartida aprobadas.
- Aportaciones de afiliados, con la clasificación patrimonial que corresponda.
- Saldos a favor de afiliados.
- Gastos operativos por categorías autorizadas.
- Cuentas de apertura, ajustes y fondos institucionales revisadas por el contador.

No clasificar aportaciones como un depósito retirable ni distribuir excedentes automáticamente. Reservas, provisiones, retenciones e impuestos requieren reglas y asientos aprobados para el régimen aplicable.

### 10.3 Ejemplos operativos de doble partida

| Evento | Débito | Crédito |
|---|---|---|
| Aportación de L 500.00 | Caja/banco: 500.00 | Aportaciones: 500.00 |
| Desembolso de L 10,000.00 | Cartera: 10,000.00 | Caja/banco: 10,000.00 |
| Devengo ordinario de L 100.00 | Interés por cobrar: 100.00 | Ingreso por interés: 100.00 |
| Cobro de cuota de L 888.49 del ejemplo A | Caja/banco: 888.49 | Interés por cobrar: 100.00; cartera: 788.49 |
| Transferencia interna de L 1,000.00 | Banco destino: 1,000.00 | Caja/banco origen: 1,000.00 |

Los intereses de un cronograma futuro no se devengan de inmediato. El tratamiento de devengo, suspensión y reconocimiento contable debe poder conciliarse con el esquema aprobado por el contador antes de producción.

### 10.4 Atomicidad, concurrencia e idempotencia

En el piloto, registrar dentro de un mismo commit de datos, visible al avanzar la rama de forma segura:

1. Validación final y bloqueos necesarios.
2. Evento financiero y detalle de aplicación.
3. Asiento balanceado.
4. Actualización de saldos y reservas.
5. Recibo/folio, auditoría, índice de idempotencia y tareas pendientes posteriores a la confirmación.

Si la actualización final de la rama no se confirma, la operación sigue sin confirmar aunque se hayan creado objetos Git intermedios. Generar PDFs derivados después mediante tareas reintentables, conservando sus datos originales en el recibo confirmado. En producción PostgreSQL sustituye este mecanismo por una transacción de base de datos.

- Clave de idempotencia por comando y registro en el mismo commit. En producción, añadir además restricción única en base de datos.
- Asociar clave a usuario/ámbito, tipo de operación y hash del contenido; el mismo identificador con contenido distinto devuelve conflicto.
- En Git, serializar la publicación con avance de rama sin `force` y revalidar contra la revisión más reciente cuando exista conflicto. En PostgreSQL, bloquear préstamo, afiliado/reservas y cuentas afectados en un orden estable. Ambos adaptadores deben evitar dobles desembolsos y uso duplicado de garantías.
- Usar versión esperada para detectar pantallas con información desactualizada.
- Reintentar conflictos con límite y validación completa; nunca informar éxito sin demostrar que el comando quedó en la rama persistida.
- Si se pierde la respuesta después del commit, consultar su clave sobre la rama más reciente y recuperar el recibo existente. No crear otra operación para sustituir una confirmación desconocida.

### 10.5 Folios y reversos

- Folios únicos por tipo y serie/año cuando corresponda. No prometer secuencias sin huecos: los intentos fallidos pueden consumir números según el mecanismo utilizado.
- Un recibo confirmado es inmutable, conserva sus líneas y no se reutiliza.
- Un reverso registra evento inverso, motivo, autorizador y referencia al original.
- Impedir reversar dos veces el mismo efecto o dejar asignaciones huérfanas.
- La reimpresión conserva folio y datos originales; indicar copia cuando se requiera.
- El reverso del principal de un pago antiguo puede afectar devengos posteriores. El MVP permite reversos financieros simples solo si no existen dependencias posteriores que requieran reconstrucción. Si existen, bloquear el reverso directo y preparar un ajuste compensatorio revisado con el contador y el motor; no recalcular silenciosamente el historial.

### 10.6 Fechas y períodos cerrados

- Conservar fecha de negocio, fecha de registro, usuario y referencia documental.
- Por defecto, los nuevos movimientos financieros se registran en la fecha de negocio abierta actual.
- No permitir pagos retroactivos arbitrarios ni insertar eventos antes de otros ya procesados en el préstamo.
- Un comprobante histórico puede conservar su fecha documental, pero el sistema no debe fingir que fue aplicado económicamente en esa fecha.
- Una corrección que requiera efectos retroactivos necesita un procedimiento explícito con análisis de devengos y períodos. Su automatización queda fuera del MVP.
- Los saldos iniciales se incorporan por el flujo especial de migración, no como cobros ficticios del día.
- Período cerrado: impedir modificaciones ordinarias. Los ajustes se hacen en período abierto con referencia al hecho original, conforme al criterio contable aprobado.

---

## 11. Caja, bancos, conciliación y cierre

### 11.1 Operaciones mínimas

- Registrar cuentas reales: caja y bancos, moneda, estado y saldo inicial aprobado.
- Ingresos por aportaciones y cobros, vinculados con el recibo correspondiente.
- Egresos por desembolsos, devoluciones y gastos autorizados con comprobante.
- Transferencias internas con dos efectos en un solo evento; no tratarlas como ingreso o gasto.
- Rechazar desembolsos sin fondos contables disponibles. No permitir caja negativa; un sobregiro bancario solo puede habilitarse si existe una política específica.
- Registrar movimientos bancarios importados para conciliación, sin asumir que una fila bancaria es automáticamente una aportación.

### 11.2 Conciliación

Cada movimiento se marca como pendiente, conciliado o con diferencia. Comparar referencia, monto, fecha y cuenta; permitir conciliación manual autorizada.

No borrar movimientos no conciliados ni dar por recibida una transferencia solo porque se adjuntó una imagen. Definir si el registro queda pendiente de verificación bancaria antes de producir efectos definitivos.

Los comprobantes pendientes no aumentan aportaciones ni reducen deuda hasta su confirmación. La fecha efectiva admitida se determina antes del asiento; si el comprobante es de una fecha ya procesada, debe seguir el procedimiento de corrección documentado.

### 11.3 Cierre diario y mensual

1. Completar procesos de devengo a la fecha.
2. Cuadrar caja y cuentas; registrar diferencias y autorizaciones.
3. Revisar recibos, desembolsos, reversos y pendientes.
4. Conciliar auxiliares de afiliados/préstamos con sus cuentas de control.
5. Confirmar que existe protección externa recuperable hasta el punto de cierre, incluidos documentos confirmados.
6. Guardar acta/resumen inmutable y bloquear el período correspondiente.

Un cierre no borra movimientos ni reinicia la historia. Los reportes históricos se calculan a su fecha de corte usando eventos y condiciones vigentes en esa fecha, no usando la mora o las políticas actuales.

---

## 12. Reportes y exportación

| Reporte | Contenido mínimo |
|---|---|
| Estado de cuenta individual | Aportaciones, créditos, movimientos, saldos y fecha de corte |
| Aportaciones por período | Esperado, recibido, aplicado y pendiente por afiliado |
| Acumulado de aportaciones | Saldo individual, garantía y devoluciones |
| Cartera activa | Producto, afiliado, desembolso, capital pendiente y vencimiento |
| Cartera por atraso | Capital vencido, días, interés y mora por separado |
| Cobros del día/mes | Recibos, medio, cuenta y componentes |
| Desembolsos | Principal, neto entregado, cargos, aprobador y cuenta |
| Créditos navideños | Campaña, fecha final, saldos y vencimientos próximos |
| Caja/bancos | Saldo inicial, entradas, salidas, saldo final y conciliación |
| Reversos y excepciones | Original, efecto, motivo y responsables |
| Auxiliar y conciliación | Asientos, débitos/créditos y diferencias entre controles y detalles |
| Respaldos | Ejecuciones, punto recuperable, errores y pruebas de restauración |

Filtros por fecha, producto, afiliado, cuenta y estado. Exportaciones CSV compatibles con Excel y PDF para estados y comprobantes; XLSX puede añadirse si aporta valor.

Aplicar permisos y ocultar columnas sensibles cuando corresponda. Registrar exportaciones masivas en auditoría, sin incluir datos personales completos en logs. Neutralizar fórmulas en CSV para valores que comiencen con `=`, `+`, `-` o `@` cuando sean texto aportado por usuarios.

Una exportación de reportes no es un respaldo de restauración.

---

## 13. Arquitectura web para GitHub Pages y evolución

### 13.1 Arquitectura elegida para las pruebas

| Componente | Tecnología/ubicación | Responsabilidad |
|---|---|---|
| Frontend | React + TypeScript + Vite, compilado a HTML/CSS/JS y publicado en GitHub Pages | Pantallas, formularios, navegación, consulta y descarga de documentos de prueba |
| API mínima | Node.js/TypeScript en un servicio de funciones o alojamiento compatible, fuera de Pages | Autenticación, permisos, validación, cálculo definitivo y guardado |
| Dominio financiero | Paquete TypeScript compartido con biblioteca decimal mantenida | Reglas, amortizaciones, devengo, aplicación de pagos e invariantes |
| Persistencia del piloto | Repositorio privado de GitHub, rama `coopasaportes-data` | Afiliados ficticios, productos, documentos de muestra, eventos, asientos, recibos y estados |
| Código | Rama `main` del mismo repositorio cuando el plan lo permita | Frontend, API, pruebas, documentación y workflows |
| Copia independiente | Archivo cifrado en un destino separado y/o descarga custodiada | Recuperar aunque se pierda el repositorio o su cuenta |

**La API pequeña es parte de la solución.** GitHub Pages no ejecuta código de servidor, no ofrece una base de datos y no puede guardar por sí mismo los cambios de un formulario en el repositorio [G1]. El navegador envía un comando a la API; esta valida y hace el commit mediante GitHub.

Toda la información persistente de negocio del piloto está en GitHub. Se excluyen del repositorio, deliberadamente, secretos, claves, tokens y estado temporal de autenticación. No se requiere PostgreSQL, Firebase o Supabase para almacenar los saldos del piloto.

Una implementación que solo guarda en el navegador, obliga a descargar JSON tras cada cambio o necesita un desarrollador para hacer commits manuales **no cumple** el guardado compartido solicitado.

### 13.2 Ámbito permitido de la prueba

GitHub documenta limitaciones para usar Pages como hosting de negocios transaccionales o para transacciones sensibles [G2]. Por ello:

- Mostrar permanentemente «ENTORNO DE PRUEBAS — DATOS FICTICIOS».
- Usar afiliados inventados, identidades/RTN claramente sintéticos, correos de ejemplo y documentos de muestra.
- No cargar escaneos de identidad, direcciones, teléfonos ni expedientes reales.
- No ejecutar desembolsos, cobros, pagos bancarios ni operaciones comerciales reales desde Pages.
- Probar el flujo completo y la persistencia entre dispositivos con esos datos.
- La gerente valida usabilidad y cálculos; la operación financiera real se habilita después de la migración.

Este límite no impide probar el software funcionalmente ni guardar los datos de la prueba en GitHub. Evita confundir una demostración compartida con el alojamiento definitivo de una cooperativa.

### 13.3 Organización del repositorio y publicación

Opción preferida: un repositorio privado, si el plan contratado permite publicar Pages desde él [G1].

```text
Rama main:
  apps/web/                 React, TypeScript y Vite
  apps/api/                 API mínima y adaptadores
  packages/domain/          reglas y cálculos decimales
  packages/contracts/       esquemas y tipos de comandos/datos
  tests/                    dominio, integración y E2E
  docs/                     especificaciones y manuales
  .github/workflows/        publicación y tareas autorizadas

Rama coopasaportes-data, aislada del despliegue:
  metadata/schema.json
  config/cooperative.json
  config/products/<version-id>.json
  config/access/<user-id>.json
  state/members/<uuid>.json
  state/loans/<uuid>.json
  state/treasury/<account-id>.json
  indexes/members.json
  indexes/receipts/<year-month>.json
  events/<year-month>/<command-id>.json
  journals/<year-month>/<event-id>.json
  receipts/<year-month>/<receipt-id>.json
  documents/<uuid>/<version-id>.<extension>
  checkpoints/<checkpoint-id>/manifest.json
  operations/backup-status.json
```

Los nombres de archivo y mensajes de commit usan identificadores internos; no nombres, identidades ni montos de una persona.

El build publica **exclusivamente** `apps/web/dist`. Prohibir copiar la raíz del repositorio, la rama de datos o directorios de expedientes al artefacto. La rama de datos no tiene fuente de Pages ni se mezcla con `main` para publicar.

Si el plan no permite Pages desde un repositorio privado, utilizar un repositorio público con el código estático y otro privado para datos/API/configuración sensible. Mantener toda la información de negocio en el repositorio privado. No volver público el padrón para conseguir alojamiento gratuito.

Un repositorio privado no garantiza por sí solo que el sitio publicado sea privado; el contenido del artefacto debe tratarse como accesible al público salvo una configuración de acceso expresamente verificada [G3].

### 13.4 Despliegue estático

- Configurar `base` de Vite para `/<nombre-repositorio>/` cuando corresponda.
- Usar navegación por hash para que abrir o recargar un perfil funcione en Pages sin reglas de servidor. Una ruta no debe provocar un 404 al recargarse.
- Solo variables públicas en el bundle: URL de API, modo de prueba y datos no sensibles de presentación. Nunca `GITHUB_TOKEN`, PAT, clave privada de una GitHub App ni un secreto OAuth.
- Compilar y publicar mediante un workflow con permisos mínimos. El despliegue del frontend no necesita leer la rama de datos.
- Desplegar la API por separado y configurar sus secretos en su proveedor.
- Documentar cómo identificar versiones compatibles de interfaz, API y esquema de datos.
- Un cambio de código no inicializa ni reemplaza datos existentes. Los scripts de seed requieren entorno de prueba y confirmación explícita del destino.
- Los cambios de datos no deben desencadenar un despliegue de Pages. La aplicación consulta la revisión actual a través de la API.
- No utilizar GitHub Actions como servidor que deba atender cada clic; sus workflows pueden gestionar build, pruebas y tareas programadas, no sustituir el endpoint de escritura.

### 13.5 Credencial de acceso a GitHub

Preferir una GitHub App limitada al repositorio, con permisos de contenido necesarios y sin permisos de administración o workflows. Su clave privada permanece en la API.

Para un piloto pequeño, un token de acceso de alcance fino puede ser una alternativa **solo del lado de la API**, limitado al repositorio y con vencimiento. Verificar que el tipo de usuario/organización y los endpoints soportan ese token; no degradar silenciosamente a un token clásico de alcance amplio [G4].

El personal se autentica mediante el flujo definido; no recibe la credencial del servicio ni necesita permisos de escritura directa sobre el repositorio. No poner un PAT dentro de un formulario de Pages como mecanismo cotidiano de acceso.

La API fija repositorio, rama y prefijos permitidos en su configuración privada. No acepta del navegador un destino Git, una ruta arbitraria o una orden para modificar código/workflows. Validar identificadores y tamaños de petición, aplicar límites de solicitudes y comprobar permisos de nuevo al publicar cada comando.

### 13.6 Lectura, caché y desconexión

- Leer todos los archivos de una operación contra el mismo SHA de commit; no mezclar archivos de revisiones distintas.
- Marcar el perfil/reportes con revisión y fecha de corte.
- Caché de la API identificada por repositorio, SHA y permisos; respuestas sensibles al navegador con `Cache-Control: no-store`.
- No utilizar `raw.githubusercontent.com` público ni un JSON en el sitio como fuente del padrón.
- Si GitHub o la API no están disponibles, mostrar consulta desactualizada cuando exista caché autorizada y deshabilitar confirmaciones financieras.
- `localStorage` se limita a preferencias de interfaz. No guarda tokens, expedientes ni el saldo oficial.
- Si hay borradores locales, identificarlos como no enviados y limitarse a datos sintéticos del piloto; nunca mostrarlos como guardados en GitHub.
- Tras guardar, otro navegador autorizado debe recuperar el cambio sin reconstruir ni republicar Pages.

### 13.7 Límites de simplicidad y crecimiento

El repositorio se usa como persistencia **temporal y de bajo volumen**, no como sustituto permanente de una base financiera.

- Guardar archivos de estado por agregado/partición y eventos por comando; evitar reescribir un archivo gigante con todo el padrón y toda la historia por cada cobro.
- Limitar adjuntos del piloto a 2 MiB por documento como regla de la aplicación; no es un límite oficial de GitHub.
- Como volumen de aceptación del piloto, usar hasta 200 afiliados ficticios, 5 usuarios y 5,000 eventos; medir rendimiento y llamadas reales, sin prometer que será suficiente para cualquier uso.
- Consultar límites de API, crecimiento de Git, tiempos y cuotas del plan antes de ampliar la prueba.
- Paginar reportes, reutilizar lecturas por SHA y evitar polling agresivo.
- Mostrar consumo/errores de API y tratar límites con espera/reintento acotado. Un error 403 puede ser permiso o cuota: diagnosticarlo, no asumir siempre la misma causa.
- Medir el historial completo del repositorio, además del árbol actual; eliminar un archivo no reduce automáticamente la historia almacenada.

### 13.8 Migración para operación real

Antes de usar datos o dinero reales:

1. Mover la interfaz a un alojamiento adecuado para la aplicación, conservando su código.
2. Mantener la API y el dominio financiero, cambiando el adaptador de persistencia a PostgreSQL.
3. Importar únicamente datos de prueba si se requiere conservar la demostración; la apertura real se hace con un lote aprobado y datos reales aportados para ese fin.
4. Reemplazar el commit como unidad de confirmación por transacciones de PostgreSQL, restricciones únicas y bloqueos.
5. Mover documentos a almacenamiento privado persistente con versionamiento y respaldo independiente.
6. Habilitar respaldo base/WAL/PITR o servicio equivalente, RPO/RTO medidos y controles de producción.
7. Validar reglas, roles, régimen aplicable y aceptación institucional.

La interfaz, contratos de comandos y fórmulas no deben reescribirse. El adaptador GitHub y el adaptador PostgreSQL comparten las mismas pruebas de negocio; las pruebas de concurrencia se ejecutan específicamente para cada uno.

---

## 14. Modelo de datos lógico y persistencia en Git

### 14.1 Entidades de negocio

| Entidad | Contenido/relaciones |
|---|---|
| Cooperativa | Nombre, moneda, zona, configuración y referencias de aprobación |
| Usuario autorizado | Identificador de identidad verificada, rol, permisos, estado y versión de revocación; sin contraseñas o tokens GitHub |
| Afiliado | Código, datos del expediente, estado, documentos y versión |
| Política/producto versionado | Condiciones tipadas, vigencia, estado y aprobación |
| Obligación de aportación | Afiliado, concepto, período, esperado, aplicación y regla |
| Movimiento de aportación | Evento, importe, tipo, recibo y referencia de reverso/devolución |
| Solicitud/aprobación/reserva | Reglas evaluadas, responsables, evidencia y cupo/garantía comprometidos |
| Préstamo | Principal, titular, snapshot contractual, fechas y estado |
| Versión de cronograma/cuota | Ventanas, fechas, capital e interés proyectados y motivo de cambio |
| Devengo | Préstamo, componente, intervalo, base, precisión acumulada e importe contabilizado |
| Garantía/aval | Relación, monto, documentos, reserva y liberación |
| Recibo/aplicación | Folio, cabecera, líneas, componente, préstamo y obligación atendida |
| Evento financiero/asiento | Comando, fecha, detalles, débitos/créditos y relación de reverso |
| Caja/banco/conciliación | Cuenta, saldo, movimientos externos y comparación |
| Documento | Identificador, versión, tipo, tamaño, hash y ruta privada del archivo de muestra |
| Cierre/importación | Corte, totales, evidencia, lote, hash y aprobación |
| Auditoría/tarea/respaldo | Actor, acción, comando, resultado, revisión y evidencia |

Un afiliado puede tener muchas aportaciones y créditos. Los registros financieros usan identificadores estables y no desaparecen por la baja de un usuario o afiliado.

### 14.2 Formato

- JSON con versión de esquema y validación mediante esquemas tipados, por ejemplo Zod o equivalente mantenido.
- UUID para registros y comandos; números/folios de presentación independientes.
- Importes y tasas como cadenas decimales, no números JSON que el runtime convierta a punto flotante.
- Fechas de negocio `YYYY-MM-DD`; timestamps en UTC, presentación en Tegucigalpa.
- Metadatos de cada agregado: `id`, `schema_version`, `revision`, `created_at`, `updated_at` y referencias a eventos.
- Referencias por identificador; rechazar eventos con referencias inexistentes antes de publicar el commit.
- Un índice privado controla identidad normalizada y códigos. Actualizarlo en el mismo commit que el afiliado.
- Un evento registra `command_id`, actor verificado, tipo, fecha, contenido validado, efectos, asientos y referencia de revisión previa.
- Mantener eventos originales y correcciones como nuevas entradas. Los archivos de estado son proyecciones reconstruibles, no evidencia aislada de un saldo.

### 14.3 Confirmación de varias escrituras

Utilizar la API de objetos Git: leer referencia, crear blobs/árbol/commit y avanzar la rama. No hacer una secuencia de actualizaciones independientes de archivos con Contents API que pueda dejar un recibo guardado pero el saldo sin actualizar.

Algoritmo obligatorio:

1. Leer el SHA `H` de `coopasaportes-data` y obtener el árbol base correspondiente.
2. Comprobar si existe `command_id`; si existe con mismo contenido/actor permitido, devolver el resultado previo. Si difiere, rechazar conflicto.
3. Leer estado y permisos contra `H`, validar referencias, límites, fechas, garantías y reglas, y recalcular importes en la API.
4. Construir evento, asiento, recibo, estado afectado, índices e idempotencia como un único conjunto coherente.
5. Crear los blobs nuevos y un árbol que use el árbol anterior como `base_tree`; no omitirlo de modo que se borren archivos no modificados.
6. Crear un commit cuyo único padre sea `H`, incluyendo todas las escrituras del comando.
7. Actualizar la referencia con `force: false`. Solo después de un avance válido el comando aparece como confirmado.
8. Si otro usuario avanzó la rama, descartar la propuesta obsoleta, cargar el nuevo estado y repetir la evaluación completa con el mismo `command_id`, con un máximo de intentos.
9. Si la respuesta de red es incierta, buscar el comando en la rama vigente antes de reintentar. Que exista un objeto commit no alcanzado por la rama no significa que el movimiento quedó confirmado.

Las operaciones Git y la actualización sin sobrescritura están documentadas por GitHub [G5–G7]. La prueba de dos escritores es obligatoria. No utilizar `force: true`, merge automático de JSON financiero ni «gana el último que guarda».

Crear objetos intermedios no es una transacción de base de datos. La unidad de visibilidad compartida es el commit alcanzable desde la rama de datos, y solo la API autorizada puede escribirlo. En producción se sustituye por PostgreSQL.

### 14.4 Coherencia e invariantes

```text
capital_pendiente = desembolso + ajustes_aprobados - capital_cobrado - capital_condonado_válido
aportaciones = aumentos_confirmados - devoluciones - efectos_reversados
interés_pendiente = devengado - cobrado - condonado_válido - efecto_de_reversos
total_recibo = suma de aplicaciones + saldo a favor explícito
suma_débitos_asiento = suma_créditos_asiento
```

La confirmación debe comprobar todas las invariantes afectadas, no solo la existencia del archivo. Registrar una condonación separada de dinero recibido.

La foliación puede usar un contador incluido en el commit serializado; no reutilizar folios si se corrige un movimiento. Incluir siempre UUID del recibo para evitar ambigüedad.

### 14.5 Preparación del adaptador PostgreSQL

Conservar tipos y relaciones lógicas; migrar a tablas con `NUMERIC`, claves foráneas protegidas, índices y restricciones únicas. Los eventos confirmados no se borran en cascada. La cuenta de aplicación no es superusuario y los bloqueos se prueban sobre PostgreSQL real.

Definir una interfaz de persistencia para cargar una revisión, ejecutar un comando condicionado por esa revisión y recuperar su resultado. Los detalles de ramas, árboles y blobs no deben aparecer dentro de las fórmulas de amortización.

---

## 15. Servicios y contratos de aplicación

Utilizar una API mínima separada de GitHub Pages, con autenticación y permisos, que mantenga toda la información de negocio del piloto en el repositorio privado.

| Comando/consulta | Efecto o control |
|---|---|
| `create_member`, `activate_member` | Validar identidad, documentación y cupo |
| `get_member_profile(as_of)` | Perfil y saldos a una fecha de corte |
| `generate_contribution_obligations(period)` | Generación idempotente, sin entradas de caja |
| `record_receipt(command, idempotency_key)` | Cobro unificado, asignaciones, asiento y folio |
| `request_contribution_refund`, `execute_refund` | Validar elegibilidad, garantías y autorización |
| `simulate_loan` | Cálculo sin efectos financieros; devolver base y versión |
| `submit_application`, `approve_application` | Evaluación, aprobación y reserva cuando aplique |
| `disburse_loan` | Revalidar y crear un único desembolso |
| `quote_payoff(loan, date)` | Liquidación sin cobrar intereses futuros |
| `apply_extra_payment` | Registrar pago y nueva proyección de cronograma |
| `accrue_interest_through(date)` | Devengo idempotente por intervalos |
| `reverse_financial_event` | Validar dependencias y autorización; evento inverso |
| `close_period` | Conciliación, control de corte y protección de datos |
| `get_backup_health`, `request_backup` | Estado y ejecución de copia; sin restauración destructiva desde una ruta común |
| `get_sync_status`, `get_command_status` | Rama/revisión leída, conectividad y confirmación inequívoca de un comando |

Todos los comandos monetarios exigen usuario autenticado, permiso, clave de idempotencia y validación de fecha/período. Los errores devuelven código legible, campos afectados y motivo; no exponen consultas SQL ni trazas con datos sensibles.

Autenticación mediante un flujo mantenido de OAuth de GitHub, iniciado y verificado por la API, con usuarios explícitamente autorizados. Las credenciales que permiten escribir en GitHub permanecen en el servicio de API. Resolver de forma probada la sesión entre el dominio de Pages y el de API; no asumir que las cookies de terceros funcionarán. Si se utiliza una credencial de sesión corta en el navegador, mantenerla en memoria, con expiración, sin permisos directos sobre el repositorio y sin transportarla en URLs. Estado OAuth y códigos de un solo uso pueden requerir almacenamiento transitorio seguro del proveedor; no constituyen persistencia de negocio. Aplicar CSRF cuando haya cookies, validar estado/PKCE según el flujo y mantener una lista exacta de orígenes permitidos. CORS no sustituye la autenticación.

### Tareas programadas mínimas

- Generar obligaciones de aportación por período.
- Completar devengos y actualizar indicadores a fecha de corte desde la API o una tarea protegida; no depender de que un navegador permanezca abierto.
- Vencer aprobaciones/reservas no utilizadas.
- Generar documentos pendientes.
- Ejecutar copias y verificar avance de recuperación externa.
- Comprobar salud del planificador y mantener alertas internas.

Cada tarea registra inicio, fin, corte, resultado y próximo intento. Impedir dos ejecuciones concurrentes del mismo trabajo; reintentar sin duplicar movimientos. La indisponibilidad del planificador también debe generar una alerta, no solamente las tareas que alcanzan a ejecutarse.

---

## 16. Seguridad y privacidad

- Usuarios individuales autorizados en la API; no compartir una contraseña o token entre todos. En el piloto, acceso de personal mediante cuentas GitHub autorizadas; las identidades de afiliados cargadas siguen siendo ficticias.
- Sin registro público; alta interna e invitaciones cuando se implementen.
- En el piloto no capturar la contraseña de GitHub dentro de la aplicación. El proveedor autentica; la API comprueba la identidad y la lista de usuarios permitidos. Controlar intentos, expiración y revocación. Para cuentas tradicionales de producción, utilizar un proveedor o biblioteca de autenticación mantenida.
- MFA en las cuentas GitHub de gerente, aprobadores y administración técnica; documentar recuperación. Para producción, MFA también en el sistema de identidad utilizado allí.
- Permisos del servidor para consultas, documentos, exportaciones y cada movimiento.
- Cifrado HTTPS, almacenamiento cifrado en reposo y copias cifradas con claves separadas.
- Para identidad/RTN aplicar acceso mínimo y enmascarado en listados; si se incorpora cifrado por campo, diseñar búsqueda segura sin duplicar texto sensible en índices o logs.
- Archivos privados fuera del directorio público; descargas mediante autorización y enlaces de vida corta cuando proceda.
- Validar tipo real, extensión, tamaño y nombre; rechazar ejecutables y contenido activo no permitido; analizar adjuntos con un mecanismo mantenido antes de habilitar su descarga.
- En el piloto sí se almacenan datos y documentos ficticios en el repositorio privado, como pidió el usuario. Nunca versionar secretos, tokens, claves de cifrado ni datos/documentos personales reales en la rama publicada o en el artefacto del sitio. La operación real migra a almacenamiento apropiado antes de iniciarse.
- Logs técnicos sin identidades completas, claves, tokens ni contenido de documentos. Auditoría sensible con permisos y retención propia.
- Registrar acceso a documentos sensibles, exportaciones, cambios de permisos, políticas, aprobaciones, reversos y recuperación.
- La API impide editar eventos confirmados; restringir ediciones manuales de la rama, impedir `force push` y borrados cuando la configuración disponible lo permita, y conservar copia externa. Git no aporta por sí solo inmutabilidad legal: el propietario del repositorio puede alterar o eliminar historia. En PostgreSQL usar privilegios separados y controles equivalentes.
- Beneficiarios y avales son datos personales de terceros; recolectar solo lo necesario y conservar evidencia/autorizaciones aplicables.
- La retención de documentos se define con coopasaportes; no borrar historial para «limpiar» el sistema. En Git, borrar un archivo del árbol actual no elimina sus versiones anteriores. Si se cargó un secreto o dato real por error, detener exposición, revocar secretos afectados y seguir un procedimiento específico de limpieza y copias.

---

## 17. Guardado, respaldo y recuperación

### 17.1 Tres capas que no deben confundirse

1. **Guardado compartido:** cada operación queda en un commit confirmado de la rama de datos.
2. **Historial del repositorio:** conserva versiones y permite reconstruir un estado anterior mientras el repositorio y su historia estén disponibles.
3. **Copia independiente:** permite recuperar ante pérdida de la cuenta, borrado del repositorio o alteración de su historia.

Las tres forman parte del diseño. Un commit no sustituye una copia independiente; una copia descargada tampoco convierte un cambio local sin sincronizar en un movimiento confirmado.

### 17.2 Qué se guarda en GitHub

Toda la información de negocio del piloto: afiliados ficticios, datos de expedientes, políticas, documentos de muestra, aportaciones, solicitudes, préstamos, cronogramas, pagos, asientos, recibos, auditoría, cierres e importaciones de prueba.

Los PDF pueden regenerarse desde datos inmutables. Conservar también los originales de muestra que no sean regenerables. Los secretos y claves de recuperación quedan fuera del repositorio y del bundle, con custodia documentada.

### 17.3 Objetivos del piloto

| Control | Requisito |
|---|---|
| Confirmación | No mostrar «Guardado en GitHub» antes de verificar que el comando pertenece a la rama persistida |
| Referencia | Mostrar fecha de confirmación, `command_id` y revisión/commit consultable por el responsable |
| Continuidad entre dispositivos | Otro navegador autorizado recupera el mismo expediente y saldos |
| Historial | Eventos originales conservados y correcciones como nuevos eventos |
| Copia independiente | Automática cuando el proveedor lo permita; objetivo máximo de 15 minutos entre corte operativo y copia externa confirmada |
| Recuperación | Antes de compartir la prueba y después de cambios relevantes; medir tiempo con el volumen de prueba |

No anunciar RPO cero por el hecho de guardar en GitHub. No garantizar una copia cada 15 minutos solo por programar GitHub Actions: sus ejecuciones pueden retrasarse o fallar. Mostrar la antigüedad real y usar un planificador externo si se necesita sostener el objetivo.

### 17.4 Copia independiente

- Copiar contenido completo de la rama de datos y manifiesto con SHA de origen, versión de esquema, conteos y hashes.
- Cifrar el archivo con una herramienta/biblioteca mantenida y conservar la clave fuera de Git.
- Enviar a un almacenamiento independiente autorizado o descargar para custodia como respaldo manual complementario.
- Mantener historial Git completo mediante un mirror/bundle técnico cuando se requiera conservar también la secuencia de commits; un ZIP del árbol actual por sí solo no incluye esa historia.
- Retención técnica propuesta: 30 copias diarias y 12 mensuales; ajustar con la política de coopasaportes. No son plazos legales.
- No guardar como única copia otro directorio del mismo repositorio, un artifact temporal de CI o un archivo en la misma cuenta comprometida.
- La copia externa es adicional: no quita que la información principal del piloto se guarde en GitHub, como pidió el usuario.

Si falta configurar el destino independiente, la aplicación informa «Guardado en repositorio; respaldo independiente pendiente». No mostrar un estado verde de protección completa.

### 17.5 Salud visible

- Repositorio lógico y rama configurados, sin exponer secretos.
- Revisión leída y última confirmación real.
- Estado de API y acceso a GitHub.
- Última copia independiente exitosa y su corte cubierto.
- Última restauración probada y resultado.
- Fallas de credenciales, cuotas, planificador, integridad o archivos faltantes.

Un dato optimista en memoria no actualiza la fecha de respaldo. Si la aplicación no sabe si un comando se confirmó, muestra «Confirmación pendiente de verificar» y permite consultar el resultado, sin generar otro cobro.

### 17.6 Recuperación del piloto

1. Suspender escrituras desde la API y registrar el incidente.
2. Identificar revisión válida o copia independiente, sin sobrescribir el único origen.
3. Recuperar los archivos de la rama en un repositorio privado aislado.
4. Validar esquema, hashes, documentos y referencias; reconstruir proyecciones desde eventos cuando corresponda.
5. Conciliar débitos/créditos, aportaciones, capital, devengos, recibos e idempotencia.
6. Abrir la aplicación de prueba contra el repositorio recuperado y cotejar perfiles y reportes.
7. Documentar comandos ausentes posteriores al corte; recuperarlos con evidencia e idempotencia si es posible.
8. Validar con la gerente antes de cambiar el repositorio activo. No usar un `reset --hard` o `force push` como reparación cotidiana del historial.
9. Confirmar que el repositorio recuperado también tiene copia independiente y credenciales válidas.

Una restauración lógica de un estado anterior debe conservar la historia/evidencia del incidente; no borrar los movimientos problemáticos para aparentar que nunca ocurrieron.

### 17.7 Documentos y commits

En el piloto, cuando un documento sea requisito de una operación, incluir su blob y metadatos en el mismo árbol/commit del cambio que lo vincula. Los objetos intermedios sin referencia no deben aparecer como documentos confirmados.

Si el archivo excede el límite del piloto, rechazarlo con mensaje claro. No subirlo a una carpeta pública para eludir la restricción.

Los archivos con contenido repetido pueden reutilizar un blob cuando corresponda; la relación, versión y autorización de descarga permanecen explícitas. Los documentos descargados desde la API no se publican como assets de Pages.

### 17.8 Protección de producción después de la migración

Para operación real, usar PostgreSQL con persistencia durable y recuperación continua mediante respaldo base y WAL/PITR o servicio administrado equivalente [R3]. Añadir documentos privados versionados y copia a un dominio de fallo independiente.

Objetivos propuestos de producción: RPO de 15 minutos y RTO de 4 horas, medidos con base y documentos. Si el proveedor solo ofrece copia horaria, declarar ese RPO distinto; no afirmar cumplimiento del objetivo original.

Requerir restauración integral antes de producción y prueba mensual. La cuenta de la aplicación no debe borrar respaldos existentes. Custodiar claves separadas y disponer de un responsable alterno.

Si coopasaportes exige pérdida cero, evaluar replicación síncrona entre dominios de fallo y su costo; un commit en GitHub o una copia diaria no representan esa garantía.

### 17.9 Prueba mínima de recuperación

Con datos sintéticos: varios afiliados, dos aportaciones parciales, los tres productos, pagos, abonos, un reverso válido y documentos de muestra. Recuperar fuera del repositorio original y demostrar:

- Mismos conteos, folios y referencias.
- Mismos saldos por afiliado y préstamo, exactos al centavo.
- Asientos balanceados y auxiliares conciliados.
- Documentos con hash válido.
- Reintento de un `command_id` antiguo sin duplicación.
- Inicio de sesión autorizado y descarga de estado de cuenta.
- Duración real y corte recuperado documentados.

El botón «Descargar backup» debe producir una copia utilizable; no un archivo incompleto con solo los afiliados visibles en pantalla.

---

## 18. Migración de datos existentes

### 18.1 Fuentes

Identificar Excel, libros, recibos, estados y otros controles para preparar las plantillas. Durante la prueba de Pages, utilizar exclusivamente copias sintéticas o anonimizadas de forma irreversible; no importar los originales con datos personales. Las fuentes reales se revisan en un entorno autorizado para preparar la migración posterior. Crear plantillas CSV de afiliados, aportaciones/saldos iniciales, créditos vigentes y caja/bancos.

### 18.2 Flujo

1. Definir fecha de corte y responsable que certifica los datos.
2. Limpiar duplicados de identidad sin unir personas automáticamente por nombres parecidos.
3. Importar a un área de preparación, mostrando errores por fila y sin movimientos definitivos.
4. Comparar totales por afiliado, producto y cuenta con el control de origen.
5. Preparar un lote de apertura balanceado y su acta. No usar diferencias automáticas como ingreso.
6. Ejecutar respaldo y comprobar recuperación externa hasta el corte previo.
7. Aprobar y ejecutar una sola vez el lote; asociar hash del archivo y clave de importación.
8. Emitir reporte de conciliación y una muestra de estados individuales.
9. Conservar fuentes y acta en almacenamiento privado, con acceso y retención definidos.

### 18.3 Créditos históricos

Un crédito vigente necesita capital pendiente, interés devengado pendiente, mora/cargos si existen, condiciones contractuales, pagos pendientes, garantías y último corte de cálculo.

Si no existe toda la historia, registrar **saldo de apertura al corte** con procedencia y limitación explícitas. No fabricar cuotas pagadas, recibos anteriores ni una tasa deducida solo del saldo.

El saldo de apertura no es un desembolso nuevo ni un cobro del día. Las condiciones y el cronograma restante deben ser revisados con coopasaportes para evitar devengar de nuevo intereses ya incluidos.

No importar únicamente un «saldo total» mezclando capital e interés y luego calcular nuevos intereses sobre ambos.

---

## 19. Plan de trabajo adaptado al piloto web

**Estimación orientativa:** 25–35 días hábiles para un piloto funcional con API y persistencia Git, más dos semanas de prueba acompañada. La puesta en producción con datos reales tiene una fase adicional de migración y validación. Ajustar después de revisar el repositorio y las políticas.

| Fase | Duración orientativa | Trabajo | Condición de salida |
|---|---|---|---|
| 0. Preparación | 2–3 días | Revisar reglas, repositorio/plan, usuarios, destino de API y separación de datos | Arquitectura y pendientes documentados, sin publicación de expedientes |
| 1. Web y guardado compartido | 3–4 días | Vite/Pages, API, acceso, rama privada, commit coherente e idempotencia | Crear un registro ficticio desde la web y recuperarlo en otra computadora |
| 2. Preservación y expedientes | 3–4 días | Documentos de muestra, perfiles, copia independiente y ensayo de recuperación | Recuperación inicial comprobada; expediente único completo |
| 3. Aportaciones | 3–4 días | Obligaciones, pagos parciales, recibos y asientos | Saldos y recibos conciliados sin duplicación |
| 4. Motor financiero | 5–6 días | Bases, calendarios, amortizaciones, devengo y liquidación | Casos de referencia e invariantes aprobados |
| 5. Créditos y cobros | 4–5 días | Los tres productos, garantías, aprobaciones, desembolso de prueba y abonos | Recorrido completo persistido y reglas por versión |
| 6. Reportes y cierre | 2–3 días | Perfil consolidado, caja, conciliación, PDFs y cierres | Totales reconciliados a fecha de corte |
| 7. Aceptación y resistencia | 3–4 días | E2E, concurrencia, cuotas/API, despliegues y restauración completa | Criterios de aceptación demostrados y manual breve |
| 8. Prueba acompañada | 2 semanas | Gerente usa datos ficticios y se corrigen incidencias | Informe de resultados y decisiones de producción |
| 9. Migración para operación real | Estimar tras el piloto | Hosting adecuado, PostgreSQL, documentos privados, apertura, respaldos y controles | Aceptación institucional previa al uso de dinero y datos reales |

### Responsabilidades

- **Gerente:** validar expediente, reglas, usabilidad, reportes y escenarios de prueba.
- **Responsable financiero/contador:** revisar catálogo, devengo, aperturas, cierres y ajustes.
- **Desarrollo:** frontend, API, dominio, persistencia, pruebas y evidencias.
- **Responsable técnico:** repositorio, servicio de API, secretos, cuotas, respaldo y recuperación.
- **Órgano autorizado:** aprobar políticas/excepciones que excedan la atribución de la gerente.

Registrar personas responsables y custodio alterno. No dejar la recuperación vinculada únicamente a la cuenta personal de quien desarrolló.

### Si hay que reducir alcance

Conservar guardado compartido, expedientes, aportaciones, cálculo, créditos, cobros, permisos y recuperación. Reducir primero gráficos, avisos externos, personalización y portal del afiliado. No reemplazar el guardado en repositorio por almacenamiento local para aparentar un avance.

---

## 20. Pruebas y aceptación del piloto

### 20.1 Motor financiero

- Casos A–D de la sección 8.12 con resultados exactos.
- Cero interés, un período, mínimos y ajuste de última cuota.
- Factores irregulares comprobados con un cálculo independiente.
- Fin de mes, febrero, quincenas y primer tramo incompleto.
- Abono que divide el devengo sin repetir días ni cobrar sobre capital reducido.
- Igual devengo acumulado ejecutado junto o dividido en tareas.
- Pago puntual, gracia, atraso, topes y ausencia de interés sobre interés.
- Pago parcial, reducción de plazo/cuota, navideño con abono y liquidación anticipada.
- Cambio de política que no altera contratos existentes.
- Cronogramas cuyo capital suma exactamente el principal y termina en cero.

### 20.2 Integración real con GitHub

Utilizar un repositorio privado de prueba separado y credenciales custodiadas por la API:

- Crear afiliado desde la aplicación y verificar sus archivos y evento en la rama.
- Consultarlo desde otro navegador sin depender de `localStorage`.
- Guardar evento, asiento, recibo y estados en un único commit visible.
- Simular fallo al crear blobs, árbol o commit: ningún movimiento parcial aparece como confirmado en la rama.
- Simular fallo/respuesta perdida después de avanzar la rama: recuperar el mismo recibo por idempotencia.
- Lanzar dos cobros concurrentes sobre el mismo préstamo: uno revalida después del conflicto; no se pierde un movimiento ni se sobrepaga capital.
- Dos préstamos compiten por cupo/garantía: el segundo usa el estado actualizado y se rechaza si excede el límite.
- Reintentar mismo comando y distinto contenido: devuelve conflicto, no sobrescribe.
- Confirmar que no existe `force: true` en el flujo de guardado.
- Verificar que la API usa el árbol base y conserva archivos no modificados.
- Probar token vencido, permisos insuficientes, API sin servicio y cuota agotada, sin mostrar falso éxito.
- Desplegar una nueva versión del frontend y demostrar que los datos continúan intactos.
- Acceder al sitio sin autenticar: no obtiene padrón, documentos, tokens o JSON de datos privados.
- Inspeccionar el artefacto publicado: solo assets estáticos y configuración pública.

### 20.3 E2E con Playwright

1. Personal autorizado inicia sesión mediante el flujo de acceso definido.
2. Registra un afiliado ficticio y detecta una identidad sintética duplicada.
3. Crea obligación de aportación y registra dos cobros parciales.
4. Consulta perfil, recibos y revisión guardada.
5. Cierra sesión y recupera la información desde otra sesión/dispositivo.
6. Configura versiones de los tres productos con condiciones de prueba.
7. Solicita, aprueba y desembolsa un préstamo normal de prueba.
8. Prueba límite combinado con un rápido y campaña/vencimiento del navideño.
9. Registra pago parcial y abono a capital, comparando cronograma anterior y vigente.
10. Liquida anticipadamente sin cobrar interés futuro.
11. Ejecuta reverso permitido y verifica el original y su compensación.
12. Conciliación, cierre y descarga de estado de cuenta/PDF.
13. Operador sin permiso intenta comando directo: la API lo rechaza.
14. Interrupción de red y reintento: ningún movimiento duplicado.
15. Recupera copia independiente en otro repositorio y coteja los mismos saldos y documentos.

Los cálculos críticos se prueban por importes y efectos, no solamente buscando un botón o texto en pantalla.

### 20.4 Aceptación de la gerente

- [ ] Abro la aplicación web en el enlace de Pages y distingo que es un entorno de pruebas.
- [ ] Uso datos ficticios, sin subir documentos o información personal real.
- [ ] Encuentro a una persona por nombre, identidad sintética y código.
- [ ] Veo aportaciones, créditos, documentos e historial en un expediente.
- [ ] Los cambios quedan en el repositorio y aparecen en otra computadora.
- [ ] No necesito editar JSON ni hacer commits manuales.
- [ ] Una aportación pendiente no se confunde con dinero recibido.
- [ ] Los cobros muestran su distribución entre capital, intereses y otros conceptos.
- [ ] Cada producto conserva sus condiciones y documentos de aprobación.
- [ ] Las garantías no se usan dos veces por encima de su límite.
- [ ] Los abonos y cancelaciones no cobran interés futuro no devengado.
- [ ] Doble clic o reintento no duplica un movimiento.
- [ ] Las correcciones dejan historial y motivo.
- [ ] Caja, auxiliares y reportes coinciden al corte.
- [ ] Un despliegue de código conserva toda la información guardada.
- [ ] Veo última confirmación en GitHub y último respaldo independiente por separado.
- [ ] Se restauró una copia fuera del repositorio original y se comprobaron saldos/documentos.
- [ ] Existe una ruta definida para operar con datos reales fuera de Pages.

### 20.5 Rendimiento y límites

Probar con hasta 200 afiliados ficticios, 5 usuarios y 5,000 eventos. Registrar tiempos de perfil, confirmación, reportes y recuperación. Como objetivo orientativo, perfil menor de 3 segundos y confirmación menor de 8 segundos en condiciones normales; medir y ajustar con evidencia, sin atribuir un SLA al proveedor.

Evitar una solicitud a GitHub por cada campo o fila renderizada. Si la latencia, el tamaño o las cuotas impiden el piloto esperado, optimizar lecturas/particiones y limitar volumen; no ocultar errores ni confirmar localmente.

Para producción ejecutar además pruebas específicas de PostgreSQL: atomicidad, restricciones, bloqueos, conciliación, migración y recuperación continua con documentos. Las pruebas del adaptador Git no prueban esos mecanismos de base de datos.

---

## 21. Mejoras sugeridas y prioridad

| Prioridad | Mejora | Beneficio | Momento |
|---|---|---|---|
| Alta | Lista de revisión diaria de aportaciones, vencimientos y respaldo | Permite a la gerente detectar pendientes sin revisar cada perfil | MVP |
| Alta | Estado de cuenta individual con corte y desglose | Reduce consultas y facilita aclarar diferencias | MVP |
| Alta | Alertas por reglas y reservas de cupo/garantía | Evita exceder capacidad o comprometer dos veces aportaciones | MVP |
| Alta | Importación con vista previa y conciliación | Evita trasladar errores de Excel a producción | MVP |
| Alta | Respaldo externo y ensayo de recuperación | Protege frente a pérdida del servidor y fallas de acceso | MVP |
| Media | Carga por lote de aportaciones y cobros | Ahorra tiempo cuando existe una deducción consolidada | Después de estabilizar; con vista previa e idempotencia |
| Media | Exportación específica para el contador | Reduce transcripción y mejora conciliación | Fase 2 |
| Media | Portal del afiliado solo de consulta | Permite descargar estado y ver saldos propios | Fase 2, con aislamiento por afiliado probado |
| Media | Recordatorios de vencimiento autorizados | Mejora cobranza sin alterar reglas del crédito | Fase 2 |
| Media | Reestructuración formal y correcciones retroactivas | Atiende excepciones sin editar saldos manualmente | Fase 2, con reglas y pruebas específicas |
| Media | Reservas/provisiones y formatos aplicables | Facilita reportes contables o de supervisión | Según clasificación y obligaciones reales de coopasaportes |
| Baja | Gráficos adicionales y personalización extensa | Mejora presentación, pero aporta menos que conciliación y calidad de datos | Después del piloto |

Para un sistema simple, la primera mejora debe ser facilitar el trabajo diario de la gerente, no añadir numerosos módulos que casi no se utilizan.

---

## 22. Riesgos concretos y tratamiento

| Riesgo | Tratamiento del diseño |
|---|---|
| Confundir aportaciones con ahorro/ingreso | Categorías separadas y catálogo validado |
| Tasas ambiguas | Unidad, base, versión y ejemplos visibles |
| Planilla de amortización distinta del saldo real | Separar cronograma, devengo y movimientos |
| Modificar reglas y afectar el pasado | Snapshots y versiones inmutables |
| Perder datos al cambiar servidor | Copia externa, manifiestos y ensayo de recuperación |
| Robo/borrado con credenciales de aplicación | Privilegios limitados y retención externa independiente |
| Datos iniciales incorrectos | Área de preparación, acta y conciliación individual |
| Uso simultáneo de la misma garantía | Reservas y confirmación serializada en Git; bloqueo transaccional en PostgreSQL |
| Exponer expedientes en Pages | Datos ficticios, rama privada y publicación solo de `dist` |
| Guardado aparente en el navegador | Confirmación por revisión Git y comprobación desde otra sesión |
| Token incluido en el bundle | Credencial únicamente en secretos de la API; revisión del artefacto |
| Perder cambios por guardados simultáneos | Revalidación contra nuevo SHA y avance de rama sin sobrescritura |
| Crecimiento o cuota de GitHub | Particiones, volumen acotado y migración prevista |
| Ajustes que alteran intereses posteriores | Bloqueo de reversos dependientes y procedimiento de corrección |
| Dependencia de una sola persona | Manuales, custodio alterno y recuperación practicada |
| Confundir programa con cumplimiento total | Validación del régimen, estatutos, catálogo e informes aplicables |

---

## 23. Validación institucional y referencias

El diseño toma Honduras como supuesto. Antes de producción, coopasaportes debe proporcionar su nombre legal, estatutos, clasificación, reglamento de crédito, régimen de aportaciones, atribuciones y obligaciones de información.

El Reglamento de la Ley de Cooperativas contiene definiciones de aportaciones y prevé que los estatutos regulen ingreso/retiro, clases de aportaciones y su devolución. Por eso estas condiciones deben provenir de los documentos de coopasaportes, no de una tasa o regla inventada por el programador. Esta es una decisión de diseño informada por la referencia [R1].

CONSUCOOP publica disposiciones sobre clasificación y contabilización crediticia, incluida una circular de 2026 relativa a créditos automáticos [R2]. Esta referencia no demuestra que un «crédito rápido» de coopasaportes pertenezca a esa categoría ni que una norma particular le resulte aplicable. Verificar aplicabilidad y reformas con el responsable institucional.

No declarar que el software está «certificado por CONSUCOOP» ni que cumple toda la normativa únicamente por implementar este documento.

### Referencias consultadas el 16/10/2026

- **[R1]** Secretaría de Finanzas, publicación del **Acuerdo No. 041-2014, Reglamento de la Ley de Cooperativas de Honduras**. Referencia de contexto; no constituye una revisión exhaustiva de reformas posteriores: <https://www.sefin.gob.hn/wp-content/uploads/2016/11/AcuerdoNo041-2014.pdf>.
- **[R2]** CONSUCOOP, **Circular SCAC-005-2026, Clasificación y Contabilización de Créditos Automáticos**. Su aplicación al caso se debe confirmar: <https://consucoop.hn/Biblioteca/wp-content/uploads/2026/05/Circular-SCAC-005-2026-Clasificacion-y-Contabilizacion-Creditos-Automaticos.pdf>.
- **[R3]** PostgreSQL, **Continuous Archiving and Point-in-Time Recovery**. Base técnica para la estrategia de recuperación; revisar la documentación de la versión elegida: <https://www.postgresql.org/docs/current/continuous-archiving.html>.
- **[G1]** GitHub, **What is GitHub Pages?** Tipo de alojamiento, planes y estructura de URL: <https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages>.
- **[G2]** GitHub, **GitHub Pages limits**. Restricciones de uso y límites del servicio: <https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits>.
- **[G3]** GitHub, **Creating a GitHub Pages site**. Visibilidad del contenido publicado: <https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site>.
- **[G4]** GitHub, **Managing your personal access tokens**. Alcance, seguridad y limitaciones de tokens: <https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens>.
- **[G5]** GitHub, **REST API endpoints for Git references**. Actualización de referencia con `force: false`: <https://docs.github.com/en/rest/git/refs>.
- **[G6]** GitHub, **REST API endpoints for Git trees**. Árbol base y cambios de archivos: <https://docs.github.com/en/rest/git/trees>.
- **[G7]** GitHub, **REST API endpoints for Git commits**: <https://docs.github.com/en/rest/git/commits>.

Las referencias técnicas no sustituyen pruebas reales del despliegue. La lista normativa es orientativa, no exhaustiva.

---

## 24. Entregables de Claude Code

1. Aplicación web estática compatible con GitHub Pages y workflow de publicación.
2. API mínima desplegable aparte, con autenticación, permisos y credenciales privadas.
3. Adaptador GitHub que confirma comandos coherentes, sin sobrescritura y con idempotencia.
4. Estructura privada de datos de prueba y esquemas versionados.
5. Motor financiero decimal y pruebas de referencia.
6. Expedientes, aportaciones, tres productos, cobros, reportes y documentos de muestra.
7. Copia independiente, recuperación en otro repositorio y evidencia conciliada.
8. Plantillas de importación de datos sintéticos y exportación preparada para migración.
9. Manual breve de gerente y manual técnico de despliegue, secretos, cuotas y contingencia.
10. Plan de migración fuera de Pages hacia PostgreSQL antes de operar con datos reales.
11. Registro de limitaciones, decisiones de negocio y fallos pendientes.

### Documentación del repositorio

```text
docs/SDD_coopasaportes.md
docs/PLAN_TRABAJO.md
docs/REGLAS_PENDIENTES.md
docs/ARQUITECTURA_PAGES_GITHUB.md
docs/CONFIGURACION_API_SECRETOS.md
docs/FORMATO_DATOS_VERSIONADO.md
docs/CASOS_FINANCIEROS.md
docs/PLAN_PRUEBAS.md
docs/GUIA_GERENTE.md
docs/BACKUP_RESTORE.md
docs/MIGRACION_PRODUCCION.md
docs/ACTA_ACEPTACION.md
```

No escribir secretos en los manuales ni marcar una restauración o aceptación como exitosa antes de realizarla.

---

## 25. Instrucción de arranque para Claude Code

> Lee este SDD completo y revisa el repositorio. Construye una aplicación web de pruebas compatible con GitHub Pages, con React/TypeScript/Vite si no hay base previa. No intentes ejecutar un backend dentro de Pages: crea una API mínima separada que autentique, aplique permisos, recalcule importes y guarde toda la información de negocio del piloto en una rama de datos de un repositorio privado. Conserva secretos fuera del repositorio y del frontend. Empieza demostrando que un registro ficticio creado desde la web aparece en GitHub y se recupera en otra computadora, con idempotencia y control de concurrencia por avance seguro de rama. Implementa después expediente, aportaciones, créditos normales/rápidos/navideños, amortizaciones, cobros, auxiliar y reportes. Cada comando financiero debe publicar evento, asiento, recibo y estado coherente en un único commit, sin `force push`. Conserva políticas versionadas, no inventes tasas reales y no uses `localStorage` como fuente de datos compartida. Publica solo el build estático, mantén el indicador de pruebas y usa personas/documentos/movimientos ficticios. Verifica copia independiente y recuperación fuera del repositorio original. Prepara la migración a hosting adecuado y PostgreSQL antes de operar con datos personales o dinero reales. Continúa por fases, informando evidencia y bloqueos concretos; no presentes mocks o un JSON local como sustitutos del guardado solicitado.
