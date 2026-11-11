# Preparación de Prompt 3 — 11/11/2026

La ingeniería pendiente queda preparada para revisión local. Producción conserva su despliegue y sus 17 migraciones; no se activó comercio, correo, pagos ni WhatsApp automático. Los pasos de producción siguen sujetos a autorización expresa. Este informe complementa la auditoría de seguridad del 10/11; no repite su implementación.

## Git y alcance

Base local y main remoto verificados: `2f3946ca9289aba6f92e9c301a119fddbeda8435`. Rama de preparación: `main-prompt3-preparacion-20261111`. El commit local final y la comprobación remota se entregan con este informe; no se hizo push. Se guardaron los 38 archivos locales iniciales, sus SHA-256, un parche binario y el índice original fuera del repositorio. Se conservan capturas, products/, owner-review y auditorías históricas ajenas fuera del commit.

En 2f3946c ya estaban Prompt 2, migración 0017, pagos manuales, handoff WhatsApp y outbox Resend; también las correcciones anteriores de rate limit distribuido, autorización privada, revocación y locks del catálogo. El despliegue publicado es anterior: `3d6af9773f3610d2a2e05bd5aabc8c6b4d97e76b`.

Quedaban locales y se incluyen en esta preparación: revocación segura al completar el primer MFA, eliminación de desafíos al cambiar rol/desactivar, edad máxima absoluta de sesión MFA de ocho horas, presupuesto de autenticación por cuenta de 20/minuto y regresiones de cifrado, SQLi/XSS y secretos del cliente. Véanse la auditoría de seguridad y `2026-11-11-security-validation.json` para su evidencia previa. Esta preparación añade rol limitado, recuperación independiente, caché pública y evidencia operativa. La validación ampliada detectó y corrigió además la pérdida visual de la fotografía al editar un producto: PATCH ahora conserva la metadata de sus imágenes dentro de la misma transacción.

## Seguridad y rol limitado

Se implementó una matriz explícita por tabla, con migrador separado del LOGIN de aplicación. El runtime no tiene membresías, propiedad de objetos, DDL, TEMP, TRUNCATE, CREATE ROLE ni grants sobre tablas futuras; auditoría, revisiones y eventos financieros no aceptan UPDATE/DELETE. No se pretende impedir que una aplicación comprometida abuse de los permisos de negocio que sí necesita.

Prueba real en Neon Free: rama aislada `br-calm-mud-bcf5zuc8`, procedente de un padre sin tablas de usuario; base nueva `guteli_runtime_repeat_test`. LOGIN limitado mediante conexión pooled, TLS cifrado y certificado validado. Better Auth real completó contraseña, TOTP, sesiones y creación ADMIN; el mismo runtime completó catálogo, pedido/revisión, pago/reembolso, auditoría y outbox con fetch ficticio. Cero mensajes reales. DDL y alteración de evidencia se rechazaron. Evidencia: `evidence/prompt3-2026-11-11/neon-runtime-role.json`.

Neon rechazó un verificador SCRAM precomputado y su API rechazó inicializar PASSWORD NULL; se adaptó el flujo a parámetros ligados sobre TLS. El primer ensayo completó los flujos y falló por comprobar el TLS interno del pooler con pg_stat_ssl; se corrigió para medir el socket TLS del cliente y se repitió todo en una base nueva, con resultado aprobado. Los destinos anteriores se conservaron. No se cambió un rol, contraseña, red ni configuración de producción.

La revisión independiente corrigió además el transporte del backup: origen PostgreSQL remoto exige verify-full, rechaza degradación TLS y parámetros ambiguos antes de conectar. No encontró otras regresiones accionables en caché, invalidación, guardas de rol o restauración.

## Rendimiento medido

Dos builds de producción locales, misma máquina/PostgreSQL 17, 12 productos sintéticos. Baseline inmutable anterior a la caché y versión nueva; 20 GET calientes por ruta, sin concurrencia. TTFB de HTTP completo, no navegación interactiva ni Web Vitals de un teléfono. Se contaron clases de consultas sin registrar valores SQL; ese contador añade instrumentación local. Los tiempos de una pareja de ejecuciones son indicativos y sensibles a la carga de la máquina, no una promesa de latencia. Los roots locales sin imágenes y archivos de conteo se separaron por escenario para evitar caché de fixtures anteriores. JSON completos en `evidence/prompt3-2026-11-11/`.

| Ruta   | TTFB p50 antes → después | p95 antes → después | SQL por 20 GET antes → después |
| ------ | ------------------------ | ------------------- | ------------------------------ |
| Inicio | 31.6 → 5.9 ms            | 54.8 → 11.6 ms      | 100 → 0                        |
| Menú   | 18.6 → 4.8 ms            | 35.6 → 5.9 ms       | 100 → 0                        |

Las 100 consultas incluyen BEGIN, lock compartido, dos SELECT y COMMIT por petición. La mejora robusta es evitar el viaje al catálogo en SSR caliente; la magnitud temporal local es pequeña y no predice la latencia Netlify/Neon. Con catálogo vacío, cinco GET por ruta bajaron de 25 SQL a cero y siguieron respondiendo 200 sin inventar productos. Los JSON contienen muestras individuales, headers y tamaño de respuesta.

Primer acceso local, una muestra por ruta: inicio 1021 → 391 ms y menú 147 → 40 ms. La muestra anterior del prototipo había empeorado en frío; se repitieron ambos builds con las mismas variables tras retirar su loading.tsx. **Una muestra por ruta no demuestra una mejora general de arranque frío**, ni mide el arranque de Netlify o el despertar de Neon. No se habilitó compute always-on, keepalive artificial ni servicio pagado. La suspensión de Neon y el arranque de la función pueden dominar el primer acceso; esto es una hipótesis operativa, no una causa cuantificada en producción.

StorefrontShell y menú comparten React cache por render y Next Data Cache entre peticiones; solo guardan el DTO público. Edad máxima independiente de 30 s y corte por inicio/fin de promoción. Cada mutación de categoría/producto/promoción/foto y cada pedido nuevo que cambia stock invalida después del commit. Un fallo de invalidación no convierte una escritura ya guardada en error; API viva y TTL acotan el desfase. La clave separa base/storage/contexto mediante hash. No hay sesiones, pedidos ni clientes en la caché pública.

Una petición OWNER real al build local cambió Q5.25 a Q7.77: PATCH 200, siguiente SSR con el precio nuevo y API fresca con 777 centavos, usando revalidateTag real. `/api/products` conserva cinco SQL por lectura, sin cachear; checkout y aceptación de precios siguen siendo autoritativos. La actualización del cliente durante hidratación conserva esa lectura fresca: no se afirma cero SQL por visita completa.

Se añadió feedback accesible con useLinkStatus en los enlaces del menú, sin cambiar su tamaño ni el contraste del texto. Se retiró un loading.tsx experimental porque dejaba solo el fallback visible sin JavaScript; el catálogo vuelve a estar completo en el HTML inicial. Se conserva next/link y su prefetch por defecto, sin prefetch privado ni duplicar descargas. Se conservan imágenes responsive/lazy existentes y nonce CSP dinámico; HTML sigue private/no-store. Los ensayos de navegador incluyen menú/móvil, navegación y dashboard. Se actualizó la expectativa de Cache-Control de desarrollo a no-store y se reemplazaron esperas RSC de transporte por aserciones de la versión renderizada por el servidor: una traza comprobó net::ERR_ABORTED después de HTTP 200, mientras Playwright finished() quedaba pendiente. Se mantuvieron los estados HTTP y las comprobaciones de mutaciones, imágenes y precios. No se midió LCP/INP en un dispositivo real.

Nueve GET públicos de consola devolvieron 401 y no sirven para medir el backend publicado; no se atribuye esa respuesta a la aplicación ni se elude la protección. La navegación normal en Chrome sí abrió inicio y menú, mostró demo y cero productos. No se presenta esa observación como un benchmark antes/después ni como verificación de cookies/headers del nuevo código.

## Migraciones y Netlify

Consulta de producción de solo lectura: 17 registros 0000–0016 con hashes y fechas idénticos a los archivos locales; cero productos; order_payment_events ausente. En la rama Neon aislada se construyó ese mismo baseline, se aplicó 0017, se verificaron 18 hashes y se repitió migrate sin cambios. No se agregaron migraciones posteriores. El plan de recuperación conserva evidencia financiera y restaura a destinos nuevos; no propone borrar eventos ni hacer downgrade destructivo.

Inspección autenticada de Netlify, sin cambiar ajustes:

- Proyecto guteli, deployment publicado `6af16395b3a595e8a855b534`, main@3d6af97, 9/11. 2f3946c llevaba `[skip netlify]` y no está publicado. Auto publishing está ON.
- UI: Next.js, npm run build, .next, netlify/functions, Node 24.x, Ubuntu Noble 24.04. El netlify.toml versionado nuevo exige preflight + build y NODE_VERSION=22; comprobar precedencia y log efectivo en el próximo build autorizado. La prueba local usó Node 23.9.0, no replica la imagen de build alojada.
- COMMERCIAL_ORDERS_ENABLED=false, PAYMENTS_ENABLED=false, WHATSAPP_NOTIFICATIONS_ENABLED=false y los tres flags de delivery=false. NEXT_PUBLIC_DEMO_MODE=true es el estado seguro observado; la petición de mantener modos deshabilitados no se interpretó como permiso para quitar esa demostración visible.
- STORAGE_PROVIDER=netlify-blobs, DEPLOYMENT_PLATFORM=netlify. Blobs muestra tres stores de deploy y ningún store de fotografías de aplicación; es compatible con catálogo vacío. No se descargaron, borraron ni crearon objetos remotos.
- Solo Next.js Server Handler está publicado; owner-order-email aún no aparece. Schedule y guardas existen en código, pero su despliegue necesita verificarse.
- No hay variables EMAIL_* ni RESEND_API_KEY en la lista actual. SECRETS_SCAN_OMIT_KEYS contiene solo BETTER_AUTH_URL; el último deployment indica que no detectó secretos expuestos.
- Forks no miembros: Require approval. Branch deploys: solo producción; previews: cualquier PR hacia main. DATABASE_URL y secretos de autenticación están configurados en cuatro contextos, marcados como secretos. No se revelaron; no se pudo confirmar que cada contexto tiene recursos/credenciales independientes. No aprobar previews no confiables con acceso operativo.

La auditoría estática, build y pruebas privadas cubren cookies, origen, MFA y API administrativa del código nuevo. La revisión de headers/cookies/MFA de ese código **en producción** queda pendiente del despliegue y del ingreso privado del dueño. No se reutilizaron credenciales reales ni se alteró su MFA.

## Recuperación y Resend

El ensayo local PostgreSQL 17 restauró 25 tablas, 18 migraciones, 27 filas y una imagen. Fingerprints de tablas, journal, bytes de cuentas/MFA, outbox pendiente e imágenes/metadatos coincidieron; fuente intacta. Se rechazaron ciphertext manipulado y destino ocupado. Archivo AES-256-GCM con clave independiente, manifiesto y SHA-256; snapshot consistente con lock de catálogo. Evidencia: `scripts/backup/evidence/2026-11-11-local-restore.json`.

El adaptador de Netlify está implementado, pero la prueba de transporte Blobs remoto y la custodia/copia fuera de ambos proveedores no están verificadas; se ensayó un adaptador independiente sintético. No se afirma recuperación operacional de producción. El dump no contiene passwords de roles; recuperación requiere recrear los grants y credenciales limitadas por separado.

Resend requiere dominio/remitente verificados, DNS, key privada, destinatario autorizado, origen admin, fecha de activación y una prueba real aprobada; EMAIL_NOTIFICATIONS_ENABLED, EMAIL_PROVIDER_READY y EMAIL_TEST_CONFIRMED siguen cerrados. Aceptación del outbox con proveedor ficticio no prueba entrega. El runbook detalla variables y backlog.

## Validación final y autorizaciones

Resultados y fingerprints finales en `evidence/prompt3-2026-11-11/validation.json`. Los ensayos destructivos se limitaron a guteli_test local; el harness remoto solo usó la rama asignada vacía/sintética. No se ejecutaron resets ni suites destructivas contra producción. La auditoría npm usó la autorización explícita de envío de nombres/versiones a registry.npmjs.org.

| Comprobación                                  | Resultado real                                                                                                                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unitarias                                     | 472 aprobadas, 71 archivos                                                                                                                                                          |
| Integración PostgreSQL                        | 279 aprobadas, 37 archivos, incluidos MFA, pagos y rol limitado                                                                                                                     |
| Neon aislado                                  | 1 ensayo completo aprobado con TLS y LOGIN limitado                                                                                                                                 |
| Navegador relevante                           | 47 casos aprobados entre selección amplia y repetición de catálogo; demo 1 y privacidad de producción 1 adicionales: 49 distintos. No es toda la suite de navegador del repositorio |
| Build de producción local, TypeScript, ESLint | Aprobados; cero warnings ESLint                                                                                                                                                     |
| Secretos del cliente                          | 35 archivos, cero coincidencias de canarios privados del build                                                                                                                      |
| npm audit                                     | Cero avisos conocidos en todas las severidades                                                                                                                                      |
| Preflight Netlify                             | Aprobado con configuración sintética; valores reales ocultos pendientes                                                                                                             |
| Recuperación                                  | PostgreSQL real y Blobs sintéticos aprobados; transporte remoto pendiente                                                                                                           |

La selección amplia final tuvo 46 casos aprobados y una espera de transporte de catálogo fallida. Tras probar su cancelación en la traza, el escenario completo de catálogo pasó con aserciones de estado renderizado por el servidor; no se modificó runtime después de la selección amplia. Los fallos intermedios y sus correcciones están conservados en la evidencia. Los tres clusters locales se detuvieron y se conservaron sus directorios; el cómputo Neon de prueba quedó idle. Se eliminaron los archivos de credenciales generados para los ensayos, conservando evidencia y recursos sintéticos.

El preflight se ejecuta con una configuración sintética de Netlify equivalente a los flags observados. No se puede certificar el preflight de los valores reales ocultos sin ejecutarlo durante un build autorizado. Npm audit sin avisos conocidos no equivale a garantía de ausencia de vulnerabilidades.

Requieren autorización posterior: publicar/mergear Git; cambiar contextos/secretos de previews; crear backup remoto/copia externa; aplicar 0017 a producción; crear rol, credencial y grants operativos/cambiar DATABASE_URL; desplegar y validar SHA/headers/cookies; configurar Resend y enviar prueba real; retirar demo/activar comercio o proveedores. Ningún paso se ejecutó implícitamente. Ver instrucciones exactas en `docs/operations/prompt3-production-testing.md`.
