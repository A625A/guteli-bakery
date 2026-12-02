# Recuperación del release con journal 0019

El deploy histórico `3d6af97` exige exactamente 17 entradas. Conserva ese ID para un incidente que ocurra antes de avanzar el esquema y comprueba de nuevo sus guardas. Con 20 entradas devolverá 503 en `/readyz`.

El artefacto de recuperación `8be8753b1205435624e96cddee7c5b96b2ad80ed` se basa en `a01c15f`, anterior a Owner Settings. Usa los SQL y el journal definitivos. Exige las 20 entradas exactas, la fecha de 0019, el registro de configuración accesible por el LOGIN de runtime y el almacenamiento disponible. Su paquete de Netlify excluye el worker de correo. Conserva las rutas administrativas y el registro de pagos manuales existentes.

## Preparar antes de autorizar las migraciones

1. Verificar la restauración conforme a las condiciones de respaldo vigentes en el [acta de FINAL PHASE 03](../audits/2026-11-30-final-phase-03-evidencia.md). Registrar huellas, journal, pedidos, saldos, eventos de pago, outbox e inventario de imágenes. Mantener todos los envíos apagados en esos recursos.
2. Construir el release y la recuperación desde sus SHA exactos con Node 22 y OpenNext. Registrar árbol, versión del adaptador, manifiesto y SHA-256 del paquete. Subir solo a un destino de ensayo aislado autorizado. Comprobar que la recuperación empaqueta SSR y Edge y que su manifiesto carece de la función programada de correo.
3. Ensayar la conmutación de aplicación con la base ya migrada. Verificar `/readyz`, inicio, menú e imágenes, login y MFA, listado de pedidos, acceso privado a comprobantes, evidencia financiera e idempotencia de pagos manuales. Usar un LOGIN limitado con conexión pooled, DEMO activa, flags comerciales apagados y las mismas claves de sesión y recibos del ambiente de ensayo.
4. Preparar el deploy ID de recuperación en el Project ID aprobado mediante el proceso de [publicación por SHA](seguridad-produccion.md#aprobar-y-publicar-solo-el-sha-sucesor). Confirmar el ID, el contexto, su artefacto, el esquema compatible y la autorización de publicación. Los dos paquetes deben quedar disponibles en contexto `production`, sin publicar y con sus permalinks inéditos protegidos, antes de cambiar el journal productivo. Verificar que la carga preserve el ID publicado y bloqueado mediante el flujo API validado. Los borradores con contexto `deploy-preview` no son elegibles.

## Conmutar tras un fallo

1. Mantener Netlify bloqueado y los builds detenidos. Registrar hora, deploy activo, síntomas y estado del journal. Mantener DEMO activa y apagados pedidos, pagos automáticos, correo comercial, `EMAIL_SETTINGS_TEST_ENABLED`, WhatsApp, Geoapify y tarifas automáticas. Mantener fuera del runtime el migrador y `EMAIL_OWNER_TO`.
2. Verificar el recuento, el orden y las huellas del journal mediante la conexión directa autorizada. Para 17 entradas verificadas, evaluar el deploy histórico aprobado. Para las 20 entradas exactas, usar exclusivamente el ID ya ensayado para `8be8753`. Si hay divergencias o solo 18 o 19 entradas, detener la conmutación y conciliar el journal sobre una copia aislada. Cualquier avance posterior del esquema requiere autorización específica.
3. En el proyecto confirmado, publicar y bloquear el ID de recuperación autorizado mediante `lockDeploy`. Confirmar que la publicación automática y los builds siguen detenidos. Conservar la base, su journal, los mismos secretos de sesión, el almacenamiento de imágenes y los registros financieros.
4. Verificar el ID servido, `/health`, `/readyz`, inicio y menú. El propietario verifica autenticación y MFA personalmente. Verificar en modo lectura un pedido histórico, el estado de pago y su evento de auditoría. Revisar outbox y logs para confirmar que no hubo envíos. Registrar evidencia redactada de terminación.
5. Si falla la recuperación de aplicación, retener el estado de Neon y reunir evidencia para una corrección hacia adelante. Cualquier restauración de base se ensaya primero en otro destino y concilia escrituras posteriores al respaldo antes de considerar un cambio de origen. Preservar íntegros migraciones, pedidos y eventos financieros. Nunca editar el journal, purgar pagos ni revertir SQL en sitio para recuperar readiness.

## Ensayo reproducible

Preparar dos builds locales bajo Node 22 con configuración sintética en directorios separados y una base PostgreSQL 17 local vacía llamada `guteli_restore_switch`. Usar un puerto de base distinto de 5432. El ensayo usa HTTPS en el puerto 3217 y el proceso de aplicación en el puerto 3218, ambos en loopback. Desde el checkout del release ejecutar:

```sh
GUTELI_RECOVERY_DATABASE_URL=postgresql://OPERADOR@127.0.0.1:PUERTO/guteli_restore_switch \
  node --conditions=react-server --import tsx tests/support/forward-recovery.ts \
  /ruta/release/.next/standalone /ruta/recuperacion/.next/standalone
```

El script aplica el prefijo de 17, inserta un pedido pagado histórico, avanza a 20 y comprueba que el prefijo se conserva. Inicia el release, autentica con MFA, crea un pedido con aceptación de precio y registra un pago manual. Cambia el proceso al artefacto de recuperación y reutiliza la misma sesión y base. Comprueba catálogo, acceso administrativo, replay idempotente del pago, huella de los eventos financieros y cierre del checkout. El comercio se abre únicamente en el proceso de fixtures que crea el pedido sintético. La recuperación usa el perfil cerrado.

Este ensayo comprueba la conmutación local y complementa el drill de [respaldo cifrado y restauración](backup-restore.md). La validación del paquete OpenNext en un proyecto Netlify aislado y de la conexión pooled en Neon requiere aprobación y evidencia del ambiente asignado.
