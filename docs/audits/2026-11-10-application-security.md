# Auditoría de seguridad de Güteli Bakery

Iniciada el 10 y cerrada el 11 de noviembre de 2026, America/Guatemala. Repositorio: `A625A/guteli-bakery`. Destino previsto: Netlify Functions y PostgreSQL/Neon. Código revisado: árbol local de `main`, inicialmente en `3d6af9773f3610d2a2e05bd5aabc8c6b4d97e76b`. Durante la revisión otro proceso avanzó HEAD a `2f3946ca9289aba6f92e9c301a119fddbeda8435`; se comprobó que no cambió los bytes de las fuentes congeladas para las pruebas finales. Varias correcciones finales y estos entregables siguen locales: no se afirma que ese commit o el despliegue los incluyan. La huella del código probado se registra en la evidencia adjunta.

## Dictamen

**No se emite aprobación incondicional de producción.** Se encontraron y corrigieron defectos reproducibles de limitación de intentos, revocación de credenciales y privacidad, y una debilidad de concurrencia en lecturas públicas. Las pruebas locales verifican controles de acceso al panel y a sus APIs; no prueban que el despliegue real tenga los mismos cambios, variables, permisos, protección de ingreso y recuperación operativa.

No se confirmó acceso administrativo sin MFA, creación pública de dueños, falsificación de un pago verificado, lectura de datos personales por referencia pública ni ejecución de archivos subidos. Esto describe el alcance y la evidencia obtenida; no garantiza ausencia de vulnerabilidades ni certificación ASVS.

## Alcance, método y límites

- Se revisaron rutas HTTP, páginas y DAL de autenticación, aprovisionamiento, administración, pedidos, precios, pagos, imágenes, notificaciones, webhooks, configuración y privacidad; también el código instalado de Better Auth 1.7.18 y las guías incluidas en Next 16.4.2.
- Modelo de amenaza: visitante anónimo, poseedor de un enlace privado, contraseña robada, sesión robada, ADMIN intentando privilegios OWNER, solicitudes concurrentes y proveedor externo no confiable.
- Las pruebas adversarias usan PostgreSQL 17 temporal en `127.0.0.1`, base `guteli_test`, cuentas y pedidos sintéticos y transportes de notificación simulados. No se ejecutaron pruebas adversarias sobre Neon ni se enviaron correos o WhatsApp reales. La conexión Neon se utilizó únicamente para metadatos de proyecto/ramas y un SELECT de roles del catálogo del sistema, sin datos de clientes ni escrituras.
- Esta ejecución no hizo pruebas intrusivas, escaneos, ráfagas ni adivinación de contraseñas contra `guteli.netlify.app`; tampoco cambió credenciales operativas, migró Neon, creó commits, hizo push/despliegue o activó comercio real. El avance concurrente de Git corresponde a otro proceso y no demuestra que esta revisión esté publicada.
- Un inventario SHA-256 previo registró 129 archivos locales modificados/no rastreados. Otro proceso actualizó la auditoría histórica del 9 de noviembre durante este trabajo; se conservó esa edición y no se trató como evidencia de esta ejecución. La auditoría anterior del 9 de noviembre se leyó como contexto; sus resultados no sustituyeron las verificaciones actuales.
- Se consultaron OWASP ASVS 5.0 y Top 10:2025 como criterios de revisión. Este trabajo no comprueba cada requisito del estándar ni sus niveles completos.

## Hallazgos clasificados

No se confirmó un hallazgo **Critical** o **High** explotable dentro del alcance local. Los hallazgos siguientes son **Medium**, salvo el señalado como **Low**. El daño de una cuenta administrativa comprometida sigue siendo alto; la clasificación distingue eso de las condiciones necesarias para cada defecto.

### SEC-01 — Medium: reserva de intentos después de verificar la contraseña

**Archivos:** `src/server/auth/login-protection.ts:119`; regresión `tests/integration/distributed-auth-rate-limit.test.ts`.

**Condición:** solicitudes concurrentes para el mismo correo/IP podían leer el mismo contador antes de que las respuestas fallidas lo incrementaran. El control secuencial de cinco fallos no imponía ese máximo a una ráfaga concurrente. No se demostró omisión de MFA.

**Evidencia:** ocho solicitudes HTTP concurrentes atravesaban el presupuesto inicial; la regresión exige cinco respuestas de credenciales inválidas y tres limitadas. Falló antes de la corrección.

**Corrección:** reserva transaccional del presupuesto de PostgreSQL bajo un advisory lock por identidad antes de la verificación costosa. Se libera exclusivamente la reserva del intento que autentica su contraseña; los fallos permanecen. El bloqueo se libera antes del hash. Se conservó la ventana deslizante de cinco fallos/correo/IP en quince minutos y su limpieza únicamente después del MFA correcto.

### SEC-02 — Medium: protección parcial entre funciones de Netlify

**Archivos:** `src/server/auth/auth.ts:63`, `src/server/auth/rate-limit-storage.ts:15`, `src/server/auth/login-protection.ts`.

**Condición:** Better Auth usaba su almacenamiento predeterminado de memoria para los presupuestos por IP/ruta. El presupuesto adicional de PostgreSQL combinaba correo e IP, por lo que cambiar cualquiera creaba otra identidad. Reinicios/instancias independientes no compartían el límite de la biblioteca.

**Corrección:** almacenamiento compartido con consumo atómico `INSERT ... ON CONFLICT ... WHERE`, usando la tabla existente y HMAC de los identificadores. Mantiene los presupuestos de Better Auth, incluidos los de MFA y cambio de contraseña. El límite adicional por cuenta admite veinte intentos en una ventana móvil de un minuto, independientemente de la IP. No hay bloqueo permanente; los rechazos no prolongan su vencimiento. La ventana de cuenta se mantiene corta para reducir el daño de un bloqueo provocado por terceros; por eso no se usa un bloqueo indefinido y debe vigilarse el evento `AUTH_THROTTLED`.

**Evidencia:** regresiones de direcciones rotativas, consumo simultáneo y dos instancias independientes de Better Auth con el limitador activado comparten el presupuesto en PostgreSQL. La biblioteca mantiene su activación predeterminada en producción; la prueba específica la activa expresamente en el entorno sintético. No se deshabilitó un control para obtener resultados verdes.

### SEC-03 — Medium: cambio de contraseña podía conservar sesiones y desafíos anteriores

**Archivos:** `src/server/auth/credential-revocation.ts`, `src/server/auth/admin-users.ts:420`, `src/server/auth/auth.ts`; pruebas `tests/integration/credential-revocation.test.ts`.

**Condición:** la UI enviaba `revokeOtherSessions: true`, pero una solicitud directa podía omitirlo o enviarlo falso. Better Auth mantenía entonces otras sesiones. Además, los desafíos MFA creados antes del cambio de contraseña o del cierre de todas las sesiones podían completarse después. Para explotar el segundo caso se necesitaba un desafío obtenido tras el primer factor **y** un segundo factor válido; no era un acceso sin MFA.

**Corrección:** el servidor fuerza la revocación al cambiar contraseña. Versiones privadas de credenciales y marcadores de desafío en la tabla `verification` vinculan emisión y finalización a la misma versión; el hash de contraseña almacenado se usa para detectar cambios concurrentes sin registrar ni copiar contraseñas en claro. Finalización y revocación coordinan un bloqueo de la fila del usuario. Cambiar contraseña, cerrar todas las sesiones, revocar otras sesiones, cambiar rol o desactivar una cuenta invalidan desafíos pendientes; cerrar una sesión de desafío invalida únicamente ese desafío y su finalización concurrente.

**Evidencia:** doce casos HTTP verifican esta política: once reprodujeron defectos antes de sus respectivas correcciones y el control de contraseña equivocada ya conservaba el acceso legítimo. Cubren bandera omitida/falsa, contraseña equivocada sin revocación, desafío tras cambio/logout-all/sign-out y carreras controladas con operaciones reales de Better Auth, incluida la primera configuración MFA y la desactivación/reactivación por otro dueño. La revisión independiente detectó la carrera de alta inicial; sus dos regresiones reprodujeron la sesión resucitada antes de corregirla. La mutación de roles/desactivación usa la misma revocación dentro de su transacción auditada. Las sesiones creadas por un desafío invalidado no vuelven a dar acceso. Los desafíos previos a esta actualización, sin marcador, fallan cerrados y requieren nuevo ingreso; no se necesita una migración.

### SEC-04 — Medium condicional: recuperación de checkout ignoraba anonimización

**Archivos:** `src/server/orders/create-order.ts:293` y `:519`, `src/server/orders/repository.ts:98`; regresiones `tests/integration/prompt4-orders-security.test.ts`.

**Condición:** una cookie de checkout todavía válida o la repetición de una clave idempotente podía recuperar referencia, estado, importes y credencial del pedido ya anonimizado. Los recibos/revisiones normales ya rechazaban ese pedido. No se devolvieron nombres, teléfonos o direcciones en ese DTO y la ejecución operativa de anonimización permanece deshabilitada.

**Corrección:** se repite la comprobación bajo bloqueo de pedido/catálogo. La recuperación devuelve `order: null`; repetir la creación devuelve `IDEMPOTENCY_CONFLICT`. Se conserva la asociación idempotente con el pedido revocado, evitando que ocultarlo en la consulta permita crear otro pedido.

**Evidencia:** seis regresiones fallaron inicialmente y cubren GET/POST, replay y revocación concurrente durante la espera de bloqueo. No se activó ni ejecutó retención operativa.

### SEC-05 — Medium de disponibilidad: lecturas públicas serializadas con exclusión global

**Archivos:** `src/server/products/catalog-mutation-lock.ts:9`, `src/server/products/repository.ts:83`; prueba `tests/integration/catalog-read-concurrency.test.ts`.

**Condición:** cada lectura pública adquiría el mismo bloqueo exclusivo que las mutaciones del catálogo y los pedidos. Incluso consultar un slug inexistente cargaba todo el catálogo. Se demostró contención en PostgreSQL; no se produjo ni afirmó una caída del sitio real.

**Corrección:** las lecturas usan el bloqueo compartido de la misma clave y pueden coexistir; las escrituras siguen siendo exclusivas. Los slugs se filtran mediante consulta parametrizada. Se conserva coherencia de promociones/precios frente a mutaciones.

**Evidencia:** la primera regresión obtuvo `55P03` con el código previo al intentar coexistir con otro lector. Las pruebas verifican coexistencia de lectores y exclusión frente a un escritor. Quedan necesarios presupuestos de tráfico en el borde y tiempos máximos de base para limitar solicitudes abusivas: cambiar el tipo de bloqueo no resuelve por sí solo una inundación distribuida.

### SEC-06 — Low: persistencia de presupuestos de identidades abandonadas

**Archivo:** `src/server/auth/login-protection.ts:129`.

**Condición:** los intentos con correos/IP que no regresaban dejaban filas históricas porque se limpiaba únicamente la identidad del siguiente fallo.

**Corrección:** cada reserva elimina como máximo cien filas de autenticación con más de veinticuatro horas, con `SKIP LOCKED`; no toca presupuestos activos ni datos de pedidos. La limpieza es gradual al recibir tráfico, no un trabajo programado ni una promesa de borrado inmediato a las veinticuatro horas. Los sujetos están protegidos mediante HMAC.

### SEC-07 — Medium de configuración externa: rol amplio y recuperación corta

**Evidencia de lectura real:** proyecto Neon `late-mouse-14034564`, rama `main` (`br-ancient-frog-bc5lavdb`), base `guteli`. El único rol de aplicación con login listado es `guteli_owner`, miembro de `neon_superuser`, con `CREATEDB`, `CREATEROLE` y `BYPASSRLS`. Los otros dos logins son de la plataforma. No se encontró un rol de runtime restringido en esa rama. Esto no demuestra qué credencial tiene actualmente Netlify ni un acceso externo sin contraseña.

El proyecto permite conexiones públicas, su lista de IP permitidas está vacía y la retención de historial reportada es **21,600 segundos (6 horas)**; la rama principal no está marcada como protegida. Hay ramas históricas de recuperación/verificación, pero no se comprobó restauración ni una política de copias externas. La exposición pública con TLS y contraseña es habitual para Netlify; no equivale por sí sola a una base abierta, y el uso de IP de salida dinámica limita listas de IP gratuitas.

**Condición de riesgo:** si el runtime usa `guteli_owner`, una credencial filtrada o un defecto SQL tendría privilegios innecesarios. Se requiere separar el rol del runtime y DDL, verificar las credenciales efectivas de Production y establecer copia/restauración más allá de esa ventana. No se crearon roles, cambiaron contraseñas/grants/red ni se modificó la retención.

### SEC-08 — Medium: una sesión robada podía renovarse sin máximo absoluto

**Archivos:** `src/server/auth/admin-auth-route-policy.ts`, `tests/unit/admin-auth-route-policy.test.ts` y `tests/integration/credential-revocation.test.ts`.

**Condición:** Better Auth renovaba las ocho horas de expiración; una sesión usada continuamente podía seguir leyendo datos operativos sin otro ingreso. La reautenticación financiera de diez minutos ya limitaba acciones sensibles, pero no establecía un máximo para toda la sesión.

**Corrección:** el resolver compartido por HTTP y DAL exige una marca MFA de servidor válida, no futura y de menos de ocho horas, aunque `expiresAt` esté renovado. El valor no es editable por el cliente. Se conserva el orden de cambio de contraseña/enrollment y la política financiera de diez minutos.

**Evidencia:** pruebas de frontera (exactamente ocho horas, más antigua, futura e inválida) fallaron con el resolver previo; el caso dentro del límite ya era correcto. Una regresión de API renueva artificialmente `expiresAt` y comprueba que MFA antiguo no permite consultar usuarios. No requiere cambiar esquema ni credenciales.

## Verificación de autenticación solicitada

| Control                               | Resultado local / evidencia                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin` sin autenticación            | Redirección; matriz real de loaders y rutas, además de navegador                                                                                  |
| Registro público / creación de dueños | `disableSignUp: true`; aprovisionamiento solo local, transaccional y serializado cuando no hay usuarios                                           |
| Roles aportados por el cliente        | Campos `input: false`, contratos estrictos, autoridad del usuario actual en PostgreSQL                                                            |
| Sesión inválida, expirada o revocada  | DAL contra base; no se habilita cookie cache autoritativa; pruebas de expiración/revocación                                                       |
| MFA / sesión solo contraseña          | MFA exige `mfaVerifiedAt` de servidor y usuario activo; ninguna API privilegiada acepta solo contraseña                                           |
| Dispositivos recordados               | Rechazados; cookie heredada no sustituye desafío real                                                                                             |
| Cuenta desactivada                    | Acceso rechazado y sesiones revocadas; revalidación también al finalizar MFA y en mutaciones                                                      |
| Contraseña                            | Hash scrypt de Better Auth instalado; mínimo 14, sin log de contraseña; cambio distinto de la temporal                                            |
| Cookies                               | Better Auth con `Secure` en producción, `HttpOnly`, `SameSite=Lax`; cookie temporal firmada; verificar atributos reales tras desplegar            |
| Duración                              | Cookie renovable de ocho horas y máximo absoluto de ocho horas desde MFA impuesto por la política compartida; timestamp futuro/inválido rechazado |
| Rotación / fijación                   | Token nuevo en ingreso, MFA y cambio con revocación; no se acepta un identificador aportado para fijar una sesión                                 |
| Cambios críticos                      | Revocación forzada de contraseña; email, reset público, desactivación de MFA y endpoints no revisados denegados                                   |
| Reautenticación                       | MFA de hasta 600 segundos en usuarios, cobros/reembolsos y acciones destructivas definidas; revalidación en transacción                           |
| Recuperación                          | Códigos de un uso y canje concurrente único; MFA account lockout compartido de diez fallos/quince minutos entre factores/desafíos                 |
| Setup                                 | Credencial inicial de 24 horas, cambio obligatorio antes de MFA y operación; vencimiento comprobado                                               |
| Enumeración                           | Respuestas de credenciales genéricas para desconocido/inactivo/expirado; no se afirma igualdad perfecta de tiempos                                |

Los códigos MFA/recuperación y secretos se protegen conforme a Better Auth instalado; la clave de cifrado debe mantenerse fuera de Git y con acceso limitado. No se sustituyó el sistema de autenticación. Perder tanto autenticador como códigos requiere intervención privada del mantenedor: no existe un endpoint de recuperación que salte MFA.

## Autorización de todas las APIs administrativas

Inventario: 26 combinaciones de método/ruta, incluida la nueva verificación financiera. La matriz prueba visitante, sesión expirada, cuenta inactiva, cambio obligatorio de contraseña, sesión previa a MFA y roles activos. Las mutaciones se ejercitan también con Origin ausente y falso.

| Superficie                                                          | Permiso de servidor    | Controles adicionales                                                                                 |
| ------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------- |
| Analytics, pedidos y datos personales                               | OWNER / ADMIN con MFA  | DTO interno explícito; respuestas privadas                                                            |
| Categorías y productos: lista/detalle/alta/edición/baja/duplicación | OWNER / ADMIN con MFA  | Origin, versión, bloqueos y auditoría; MFA reciente en operaciones destructivas                       |
| Promociones: lista/alta/edición                                     | OWNER / ADMIN con MFA  | Origin, contrato, versión y coordinación del catálogo                                                 |
| Imágenes y media de administrador                                   | OWNER / ADMIN con MFA  | Upload limita antes del decoder; media verifica sesión                                                |
| Cambiar estado / cotización de entrega                              | OWNER / ADMIN con MFA  | Transacción, versión, restricciones de estado/pago; cancelación sensible exige MFA reciente           |
| Asignar método de pago                                              | OWNER con MFA          | Contrato, versión y consistencia con fulfillment                                                      |
| Verificar cobro / registrar reembolso                               | OWNER con MFA reciente | Importe exacto en GTQ, revisión aceptada vigente, versión, idempotencia, bloqueos y auditoría atómica |
| Usuarios: lista/alta/edición                                        | OWNER con MFA          | Mutaciones con MFA reciente; evita eliminar último dueño activo y revalida bajo lock                  |

Los ADMIN tienen acceso operativo legítimo a pedidos y clientes; no se modeló aislamiento entre sucursales o empleados asignados. La pertenencia al negocio se establece mediante cuenta administrativa aprovisionada, no por un ID enviado por el visitante. Los eventos operativos se muestran mediante el dashboard protegido; no se encontró una API pública de logs.

## Resto de la superficie web, privacidad y fraude

| Riesgo                   | Evidencia / límite                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL injection            | Drizzle/consultas parametrizadas; SQL dinámico de control usa valores parametrizados; inputs hostiles en suites de contratos y APIs. Sin concatenación ejecutable de filtros del usuario encontrada                                   |
| XSS / HTML               | React escapa texto; no se encontró HTML cliente ejecutable persistido; HTML de Leaflet es constante; CSP nonce sin `unsafe-inline` de scripts en producción. No se asegura que CSP elimine todos los XSS                              |
| CSRF / CORS              | Mutaciones con cookie exigen Origin exacto; biblioteca conserva sus controles; no se habilitan orígenes comodín con credenciales                                                                                                      |
| SSRF / redirects         | Proveedores con hosts fijos, configuración de servidor y `redirect: error`; no se toma una URL de fetch del cliente; callbacks no habilitados/paths desconocidos denegados                                                            |
| Traversal / uploads      | Solo JPEG/PNG/WebP coherentes con firma, MIME/extensión, límite de bytes/píxeles y recodificación; claves generadas por servidor; almacenamiento local con defensas de symlink; Blobs separa la selección pública de imágenes activas |
| Checkout manipulado      | Contratos estrictos; precios, promociones y cargos calculados por servidor; estados pagado/reembolso no aceptados del visitante; revisión/aceptación y cobro son autoridades distintas                                                |
| Duplicación/concurrencia | Idempotencia asociada al request, bloqueos, restricciones/versiones y auditoría transaccional; pruebas con conexiones concurrentes y rollback de auditoría                                                                            |
| Pedidos privados         | Token de 43 caracteres, hash almacenado y referencia exacta; errores genéricos; DTO público sin nombre/teléfono/dirección/notas internas; revocación consistente corregida                                                            |
| Cache/referrers          | `private, no-store`, `no-referrer`, `noindex`; proxy incluye admin incluso con extensiones; pruebas de HTML/API/redirect en producción local                                                                                          |
| Logs / WhatsApp / correo | Vocabulario fijo sin objetos de error/SQL/cuerpos; WhatsApp excluye token y PII innecesaria; outbox no envía dentro de transacción y congela idempotencia/destinatario/contenido                                                      |
| Webhooks                 | Flags de readiness, cuerpo acotado, firma HMAC, sin URL/destinatario tomado de una solicitud pública; integración desactivada por defecto                                                                                             |
| Flooding                 | Límites compartidos de autenticación y creación; lectura pública/media/recibos aún necesitan límites de borde y presupuestos de recursos; no se hicieron pruebas de carga reales                                                      |
| Prototype pollution      | Esquemas estrictos y mapeo explícito de campos; no se encontró merge profundo o evaluación de propiedades del cliente que cambie autoridad. Esto no equivale a analizar todo el código transitivo                                     |

Los enlaces privados son capacidades transferibles: un tercero que reciba uno puede consultar/aceptar ese pedido. Se conserva ese diseño, con privacidad de respuesta y sin permiso de cobro. Los paths con tokens pueden persistir en logs del CDN/proveedores/navegador; no basta el logger de la aplicación para asegurar su eliminación. Evitar analytics y enlaces externos en vistas privadas, revisar retención y acceso de esos logs y evaluar credenciales fuera del path si la operación exige protección mayor.

## Secretos y dependencias

- `npm audit` consultó el lockfile con autorización explícita para enviar nombres/versiones al registro npm: **0 avisos conocidos**. No se cambiaron dependencias ni se usa ese resultado como garantía.
- Se inspeccionó la separación `server-only` y `NEXT_PUBLIC_`. Los valores públicos encontrados son configuración de demo/transporte, no secretos administrativos o de base. La comprobación de bundles usa exclusivamente canarios sintéticos.
- Un barrido acotado de 1,861 blobs de texto alcanzables en referencias Git buscó claves privadas, formatos de tokens GitHub/AWS y URLs PostgreSQL. No encontró archivos `.env` privados versionados. Las coincidencias de URL se revisaron para separar ejemplos, contenedores, plantillas y fixtures; no se imprimieron valores sensibles. No prueba ausencia de todos los tipos de secretos, objetos inalcanzables, credenciales en imágenes o copias externas.
- No se inspeccionaron ni alteraron valores secretos operativos de Netlify/Neon; el SELECT de metadatos de roles no incluyó hashes ni contraseñas. Su acceso y rotación son tareas operativas separadas si se sospecha exposición.

## Configuración externa pendiente antes de producción

1. **Confirmar artefacto y contexto de Netlify.** No asumir que los cambios locales están desplegados. Variables privadas en contexto Production y disponibles a Functions, sin copiar credenciales a previews. En Free no se pueden limitar scopes individualmente como en planes superiores; reducir miembros/roles con acceso y deshabilitar previews no necesarios o darles una rama/base y secretos distintos. Nunca usar datos reales en pruebas o seeds.
2. **Restringir PostgreSQL.** URL pooled de runtime, directa de migración, TLS `verify-full` recomendado. El `pg` instalado conserva validación de certificado con `sslmode=require`; no se clasificó esa configuración como TLS inseguro. No usar `rejectUnauthorized:false`. Confirmar los grants efectivos, no solo el nombre del rol.
3. **Separar permisos de runtime y DDL.** Crear rol sin privilegios de administración/creación/bypass RLS, con acceso solo a tablas/operaciones necesarias. Better Auth necesita administrar sus sesiones/verification y la aplicación su outbox/auditoría; probar ese conjunto en una rama desechable antes de recortar permisos. No retirar permisos a ciegas en producción. El rol `guteli_owner` comprobado pertenece a `neon_superuser`; no debe darse por hecho que sea apropiado para el runtime.
4. **Limitar recursos sin producto costoso.** Configurar las reglas de código que permita Netlify Free (documentación consultada: dos por proyecto), priorizando autenticación y lecturas públicas/media/recibos. Verificar compatibilidad con el adaptador Next y reglas efectivas antes de declarar cobertura. Los límites por IP no detienen por sí solos botnets. Configurar `statement_timeout`, `lock_timeout` y `idle_in_transaction_session_timeout` en la sesión/rol adecuado y probar checkout, migraciones y workers por separado; la espera de conexión del pool no limita la duración de una consulta.
5. **Verificar ingreso/host/origen.** `BETTER_AUTH_URL` fija y HTTPS, `trustedOrigins` exactos y plataforma Netlify explícita. La app utiliza `x-nf-client-connection-ip`; confirmar que el borde lo reemplaza y que no exista un camino directo que evite ese borde. En otro proxy, revisar el número de saltos y la fuente IP de Better Auth antes de reutilizar esta configuración.
6. **Comprobar headers en el despliegue real.** CSP nonce, no-store de HTML/API/redirect administrativos y recibos, no-referrer, nosniff, frame denial y HTTPS/HSTS. No se deduce configuración de CDN/TLS real a partir de una prueba Next local ni de Caddy para Oracle.
7. **Respaldos y restauración.** Dump/snapshot de PostgreSQL y copia de imágenes de Blobs con acceso restringido; política de frecuencia/ventana, restauración probada en destino separado y responsable de ejecución. La preparación histórica para Oracle no demuestra recuperación de Netlify/Neon.
8. **Retención y respuesta.** Acordar plazo de datos de clientes, confirmar compatibilidad legal/contable y probar anonimización antes de autorizarla; sigue deshabilitada. Supervisar `AUTH_THROTTLED`, `AUTH_LOGIN_FAILED`, errores de autenticación y cambios auditados, sin PII. Los contadores de proceso del dashboard no reemplazan alertas persistentes del proveedor.
9. **Recuperación del dueño.** Confirmar contacto privado del mantenedor y procedimiento de pérdida/compromiso de factores. La política añade un máximo absoluto de ocho horas desde MFA. La duración renovable de la biblioteca no debe confundirse con un timeout corto por inactividad; valorar este último según el uso real. La reautenticación financiera de diez minutos permanece obligatoria.

Estas verificaciones no requieren por defecto contratar un WAF o un producto de pago. Si un control no está disponible en Free, documentar la limitación y reducir superficie/contextos antes de asumir protección.

## Pruebas y resultados

Evidencia de ciclo rojo: 17 fallos esperados en cuatro archivos (7 revocación, 6 privacidad, 1 concurrencia de lectura y 3 límites de autenticación), con 18 casos ya correctos. Base unitaria previa: 432/432. La corrida inicial de integración incluyó las seis regresiones nuevas mientras se preparaban: 240 existentes correctas y esas seis fallidas; no se presenta como suite base totalmente verde.

### Ejecución final

| Comprobación                                                 | Resultado                                                                                                                          |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Unitarias (`npm test -- --maxWorkers=2`)                     | **442/442**, 66 archivos                                                                                                           |
| Integración PostgreSQL (`npm run test:integration`)          | **269/269**, 34 archivos; repetición final aislada sin ampliar timeouts                                                            |
| Navegador: MFA, usuarios, checkout y cobros                  | **24/24**, escritorio/móvil; el caso de demo se ejecutó aparte                                                                     |
| Navegador: modo demo                                         | **1/1**, copia privada sin navegación real a WhatsApp                                                                              |
| Producción local: HTML, APIs y redirects privados            | **1/1**, `playwright.privacy.config.ts`, incluyendo build y servidor standalone                                                    |
| Secreto en cliente                                           | **35 archivos** de `.next/static` sin valores privados sintéticos suministrados                                                    |
| TypeScript / ESLint                                          | Correctos                                                                                                                          |
| Formato de archivos compatibles tocados / `git diff --check` | Correctos                                                                                                                          |
| `npm audit`                                                  | **0 avisos conocidos**, tras autorización del envío de metadatos                                                                   |
| Preservación                                                 | 26 archivos protegidos (fotos, capturas, migraciones, dependencias y configuración previa) sin cambios de bytes respecto al inicio |

Las pruebas de navegador se repitieron después del ajuste de expiración absoluta. Los tres enlaces de base de datos —runtime, pruebas y migración directa— se fijaron explícitamente a `guteli_test` en loopback; no se heredó una URL directa de Neon desde archivos de entorno. Dos clústeres desechables mantuvieron separados los esquemas de integración y navegador. El único caso omitido en el lote de 24 fue el de demo, que pasó en su configuración correspondiente. No se ejecutó la suite completa de todos los navegadores/páginas del proyecto. La validación local usó Node 23.9.0; Netlify está preparado para Node 22, cuyo entorno real/adaptador no se validó mediante despliegue.

Hubo ejecuciones de diagnóstico fallidas: sockets bloqueados por el sandbox, dos configuraciones temporales incompletas de demo/destino de WhatsApp y timeouts al competir pruebas con compilación/navegador. No se atribuyeron a vulnerabilidades. La corrida unitaria saturada falló en `create-owner-cli`, `eslint-config`, `health-timeout` (dos casos) y `privacy-cli`; los mismos casos pasaron al limitar procesos, sin modificar aserciones/timeouts. La integración en paralelo tuvo tres timeouts en `admin-auth-lifecycle` (revocación de hermano al enrolar), `admin-catalog` (reflejar mutaciones) y `distributed-auth-rate-limit` (IPs rotativas); la repetición aislada pasó los 269 casos, sin cambios de código ni ampliaciones de timeout entre ambas corridas. Se conservaron esos fallos de diagnóstico en vez de presentar las primeras corridas como verdes.

El chequeo de cliente es reutilizable: después de un build sintético, ejecutar `node scripts/check-client-secrets.mjs` con los mismos valores privados de prueba en el entorno. Falla si no hay canarios/chunks o si encuentra un valor; nunca imprime el valor. Sus dos regresiones introducen una fuga sintética y comprueban fallo sin revelarla. Es un barrido de valores suministrados, no un detector universal de secretos codificados u omitidos.

Para repetir las pruebas, preparar una base **desechable** `guteli_test` en loopback y establecer `DATABASE_URL_TEST`; para navegador, establecer también `DATABASE_URL` y `DATABASE_URL_UNPOOLED` al mismo destino. Las suites borran el esquema. Los escenarios de WhatsApp usan `NEXT_PUBLIC_DEMO_MODE=false`, el destino público esperado y `GUTELI_SUMMARY_DEMO=false`, con apertura interceptada; el caso de demo invierte ambas banderas. Los transportes de WhatsApp/correo/pagos siguen deshabilitados. No copiar estas banderas de prueba a producción.

La [evidencia de validación](evidence/2026-11-11-security-validation.json) incluye resultados, comandos, límites y SHA-256 de fuentes/configuración de prueba. El formato final de una prueba se normalizó después de ejecutar las suites y se comprobó con el scanner de TypeScript que conserva exactamente los mismos tokens; las dos huellas quedan en la evidencia. TOML se excluye del chequeo de Prettier porque no tiene parser instalado. Los logs detallados son temporales locales; los datos sintéticos no se publican como evidencia de operación real.

## Guía operativa y decisión de lanzamiento

La [guía de seguridad del dueño](../operations/seguridad-del-dueno.md) explica ingreso/MFA, códigos, phishing, fraude de cobros, cierre de sesiones, incidente, contacto técnico y recuperación/respaldos. La [guía general](../operations/guia-del-dueno.md) enlaza esta guía.

Los controles del login y las APIs administrativas pueden evaluarse con evidencia local; su aptitud operativa final depende de resolver y verificar los puntos externos anteriores. El trabajo conserva MFA, autorización, validación de origen y límites. No autoriza lanzamiento ni hace la aplicación «imposible de hackear».

## Referencias primarias consultadas

- [OWASP ASVS 5.0](https://asvs.owasp.org/) y [OWASP Top 10:2025](https://top10.owasp.org/2025/0x00_2025-Introduction/).
- [Better Auth: seguridad](https://better-auth.com/docs/reference/security), [rate limiting](https://better-auth.com/docs/concepts/rate-limit), [MFA](https://better-auth.com/docs/plugins/2fa) y código instalado 1.7.18.
- [Next.js: seguridad de datos](https://nextjs.org/docs/app/guides/data-security), [autenticación](https://nextjs.org/docs/app/guides/authentication) y guías incluidas en `node_modules/next/dist/docs/` 16.4.2.
- [Netlify: variables](https://docs.netlify.com/build/environment-variables/overview/), [rate limiting](https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/) y [scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/).
- [Neon: roles](https://neon.com/docs/manage/roles), [TLS](https://neon.com/docs/connect/connect-securely) y [PostgreSQL: timeouts del cliente](https://www.postgresql.org/docs/current/runtime-config-client.html).
