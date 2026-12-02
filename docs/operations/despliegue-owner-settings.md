# Migración de Configuración de la tienda

El procedimiento aplica al candidato consolidado de FINAL PHASE 02B para revisión en FINAL PHASE 03. La última inspección de la fase anterior encontró 17 entradas válidas (0000–0016) en Neon. Verifica el estado efectivo antes de preparar la ventana. La fusión, la migración y la publicación controlada se autorizan en una única solicitud con el alcance de cada operación. Cualquier prueba real de Resend requiere una autorización propia.

## Identificar el candidato consolidado

La rama local `main-release-phase-02b` integra `6057da402a8d5664345183b8881f1b985e46abe9` y `edd64113671e3b4d748eceb2a908c5c592eaf2ff` sobre la base `a01c15f91206e3cafcb5af2298c70100876ae0fe`. Fija el SHA completo que figura en la ficha del candidato del PR y coteja `git rev-parse HEAD` y `git rev-parse HEAD^{tree}` desde su checkout limpio. Registra el SHA y el árbol en el acta de operación antes de usar credenciales. Una fusión en GitHub puede generar otro SHA. Si cambia el commit después de la revisión, verifica la CI y el árbol de ese SHA y renueva la autorización.

## Preparar y ensayar en aislado

1. Fija el SHA y el árbol del candidato. Ensaya un paquete OpenNext con Node 22 y el lockfile del repo. Completa los controles pendientes de FINAL PHASE 01, incluyendo publicación por SHA, protección y CI acordadas, aislamiento de previews y recuperación según el [acta de FINAL PHASE 03](../audits/2026-11-30-final-phase-03-evidencia.md).
2. Identifica proyecto, rama, base, LOGIN limitado y endpoint directo del migrador. Verifica el certificado y compara fechas y SHA-256 del journal contra los SQL del checkout autorizado. Si el journal difiere de un prefijo exacto, detén el procedimiento y concilia.
3. Aplica el procedimiento de respaldo vigente y las condiciones de la excepción inicial documentada. Restaura sobre una rama o destino separado, verifica huellas y compara el journal, pedidos, evidencias de pago, auditoría, sesiones y outbox. Repite el inventario de imágenes antes de migrar. Mantén los envíos apagados. [Runbook de recuperación](backup-restore.md)
4. Sobre el clon aislado, ensaya desde el prefijo real. Si se parte de 0016, se aplican consecutivamente **0017** (evidencia de pagos), **0018** (sesiones y dispositivos) y **0019** (configuración de correo). Si ya consta 0018, se aplica 0019. Usa `npm ci` y, desde el checkout fijado, `npm run db:migrate` con `DATABASE_URL_UNPOOLED` apuntando a la conexión directa de migración por TLS. Evita copiar el valor a comandos registrados o logs.
5. Verifica 20 entradas ordenadas con sus fechas y SHA-256. Conserva los SQL 0017 y 0018 tal como están en la base común. Confirma que `owner_email_settings` tiene una sola fila sin correo, sin verificación y desactivada. La migración sella los eventos anteriores `OWNER_ORDER_EMAIL` todavía pendientes con `EMAIL_LEGACY_DISABLED`, con estado de entrega incierto si hubo intentos. Las filas ya terminales y las de WhatsApp conservan su estado. Verifica que un segundo `npm run db:migrate` deja el journal igual.
6. Reconcilia la [matriz completa](runtime-database-role.md) con los permisos efectivos del LOGIN existente o nuevo después de migrar. Desde el prefijo 0016, verifica las tres tablas nuevas y concede únicamente los permisos necesarios que falten. El script de provisión para bases desechables se usa exclusivamente en el ensayo.

   ```sql
   GRANT SELECT, INSERT ON TABLE public.order_payment_events TO "LOGIN_RUNTIME_VERIFICADO";
   GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_trusted_device TO "LOGIN_RUNTIME_VERIFICADO";
   GRANT SELECT, UPDATE ON TABLE public.owner_email_settings TO "LOGIN_RUNTIME_VERIFICADO";
   ```

   Comprueba con el LOGIN efectivo que puede registrar y leer evidencias de pago, gestionar dispositivos y leer, bloquear y actualizar la fila de correo. Verifica que carece de UPDATE y DELETE en evidencias de pago, de INSERT y DELETE en correo y de TRUNCATE y DDL en las tres tablas. Revisa privilegios heredados, pertenencias, propiedad y el journal de solo lectura. Conserva la identidad de migración fuera de Functions. [Matriz del rol](runtime-database-role.md)

## Cambiar producción cuando se autorice

1. Bloquea auto-publicación y mantén la demo y las guardas de comercio, pagos, mapas, WhatsApp automático y correo apagadas. Confirma `EMAIL_NOTIFICATIONS_ENABLED=false`, `EMAIL_PROVIDER_READY=false`, `EMAIL_SETTINGS_TEST_ENABLED=false` y `EMAIL_TEST_CONFIRMED=false`. Retira `EMAIL_OWNER_TO` de todos los contextos. Verifica que el worker anterior esté detenido o que su credencial de envío esté revocada si el deploy anterior la conservaba. Espera a que terminen sus intentos activos antes de sellar la cola anterior. Conserva el tráfico comercial cerrado durante el cambio.
2. Con respaldo verificado, aplica los pasos de esquema y de rol ensayados. Verifica el journal, la fila desactivada y la clasificación de eventos legacy. Comprueba la integridad de 0017 y 0018 y conserva los registros de evidencias correspondientes.
3. Publica manualmente el ID cuyo paquete corresponde al SHA aprobado. Confirma salud, `/readyz`, aislamiento de previews, panel OWNER y ausencia de la sección para ADMIN. En este despliegue inicial el panel debe mostrar servicio no disponible y avisos desactivados. Registra el ID y el resultado. Los cambios de configuración de correo mediante Resend quedan para [la activación autorizada del proveedor](owner-email.md).

## Parada y rollback

Antes de aprobar las migraciones, prepara y ensaya el artefacto con el journal final según el [procedimiento de recuperación 0019](recuperacion-release-0019.md). El deploy `3d6af97` devuelve 503 en `/readyz` con 20 entradas. Usa el ID preparado para el esquema que se haya verificado y mantén cerrados el comercio y los envíos. La conmutación de aplicación conserva el journal y la evidencia financiera.

[Secuencia general de publicación y aceptación](despliegue-acceso-persistente.md)
