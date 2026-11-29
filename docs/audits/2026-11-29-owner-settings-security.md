# FINAL PHASE 02 — Configuración de la tienda

Base de revisión `a01c15f`, con el diagnóstico de FINAL PHASE 01 del 29 de noviembre de 2026. La fase anterior registró un **NO-GO productivo** por falta de control de publicación, aislamiento y ensayo de recuperación externa. Esta fase entrega para revisión la configuración local de OWNER sobre PostgreSQL. Conserva las decisiones y controles operativos pendientes del diagnóstico anterior.

## Revisión independiente de seguridad

Un revisor independiente examinó en solo lectura los cambios de autorización, código de verificación, worker, migración y roles. Realizó una revisión inicial y una relectura de las correcciones.

| Prioridad inicial | Hallazgo                                                                                                                       | Corrección revisada                                                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1                | Un worker anterior que conservase su configuración podría reclamar eventos del mismo tipo y enviarlos a la dirección anterior. | El worker nuevo usa `OWNER_ORDER_EMAIL_V2`. El anterior selecciona exclusivamente `OWNER_ORDER_EMAIL`. 0019 bloquea el backlog legacy. El runbook exige retirar `EMAIL_OWNER_TO` y comprobar la parada de envíos anteriores. |
| P2                | El LOGIN limitado existente carecería de la concesión sobre la fila nueva.                                                     | Matriz y runbook con SELECT/UPDATE. `/readyz` comprueba la fila y el permiso.                                                                                                                                                |
| P2                | El procedimiento inicial de activación no distinguía la prueba individual de la aprobación de correo de pedidos.               | `EMAIL_TEST_CONFIRMED` sigue siendo una guarda de pedidos. La verificación y la prueba tienen una guarda de proveedor independiente.                                                                                         |
| P3                | Una respuesta tardía con el token anterior podía sobrescribir un bloqueo.                                                      | El worker invalida el token al bloquear. Un ensayo controla la finalización después del vencimiento de la concesión.                                                                                                         |
| P1                | El harness de navegador podía heredar una conexión directa distinta de la base local que validó.                               | El harness fija ambas URL a la misma base `guteli_test` en 127.0.0.1 y rechaza parámetros que puedan cambiar el destino.                                                                                                     |

La segunda revisión estática no dejó hallazgos bloqueantes. Confirmó el acceso OWNER, la guarda de origen, MFA real durante un máximo de diez minutos, el desafío aleatorio de 128 bits de un solo uso, los límites durables y el vínculo de los eventos con la revisión de destino. Los SQL 0017 y 0018 permanecen idénticos al candidato de FINAL PHASE 01.

## Validación reproducible

Entorno local con Node 22.23.5, npm 10.9.2, PostgreSQL 17.11 desechable y Chromium. El proveedor simulado recibió únicamente datos ficticios. En Playwright se simuló el contexto de Netlify para ejercitar las guardas sin credenciales de producción.

- `npm test -- --maxWorkers=2`. 491 pruebas en 72 archivos.
- `npm run test:integration -- --testTimeout=30000 --hookTimeout=30000` con `DATABASE_URL_TEST` dirigido a `guteli_test` en loopback y `RUNTIME_ROLE_SECURITY_TESTS=true`. 318 pruebas aprobadas en 38 archivos. Verifica el rol limitado de PostgreSQL, migraciones desde 0016 y 0018, precedencia de revisiones, concurrencia, idempotencia y fallos del proveedor.
- `npx --no-install playwright test --config=playwright.owner-email.config.ts` y la misma orden con `OWNER_EMAIL_PREVIEW=true`. Cuatro casos aprobados. Incluye el flujo de propietario en móvil y escritorio, persistencia tras reconexión, acceso anónimo y ADMIN, validación con teclado y ausencia de envío en preview.
- Tras cerrar el proceso que verificó y activó el correo, un proceso nuevo del servidor recuperó de PostgreSQL la misma dirección verificada y su activación.
- `npm run lint`, `npm run typecheck`, `npm run build` y `npm run production:check` con valores sintéticos. El escaneo del paquete inspeccionó 37 archivos de cliente y los valores privados suministrados estuvieron ausentes.
- Prettier sin avisos en los archivos del cambio sujetos a su configuración. El chequeo global reporta los mismos 66 archivos fuera del alcance en la base y el candidato.

## Riesgos residuales

- Un intento reclamado antes de cambiar o desactivar puede completar en el buzón anterior. Su cuerpo y destinatario quedan fijos. El worker bloquea los intentos posteriores de una revisión invalidada.
- La aceptación de Resend no acredita entrega. El panel indica disponibilidad de configuración y expone los fallos de envío. La entrega y los rebotes requieren confirmación por el buzón o diagnóstico en el proveedor.
- Falta ensayar el paquete OpenNext y confirmar el contexto de despliegue, runtime de la función programada, credenciales y recepción en un entorno autorizado. La revisión local usa PostgreSQL desechable y transporte simulado.

[Operación del correo](../operations/owner-email.md) · [Migración y rollback](../operations/despliegue-owner-settings.md)
