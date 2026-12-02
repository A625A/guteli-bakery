# Rol de PostgreSQL para la aplicación

Preparación del 11/11/2026. Este procedimiento está limitado a una base local desechable o una rama Neon de prueba asignada expresamente. No cambia la conexión, los roles, las credenciales, los permisos ni el despliegue de producción.

## Separación de responsabilidades

El operador conserva una conexión directa y privada con permisos de migración. La aplicación utiliza otro LOGIN creado mediante SQL: `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, `NOBYPASSRLS`, `NOINHERIT`, sin membresías, propiedad de objetos ni opciones para conceder permisos. Una conexión pooled y una directa que usan el mismo usuario **no** constituyen separación de privilegios.

El perfil actual contempla Better Auth 1.7.18, catálogo, pedidos, pagos manuales, auditoría y workers existentes. La cuenta de aplicación puede consultar y modificar credenciales, sesiones y proyecciones comerciales porque esos flujos lo requieren. El rol de base no sustituye la autorización OWNER/ADMIN ni impide que una aplicación comprometida abuse de los permisos que sí necesita.

| Tablas                                                                                                                                                         | Permisos explícitos            | Motivo                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`, `account`, `two_factor`                                                                                                                                | SELECT, INSERT, UPDATE         | Usuarios administrados, cambio de contraseña, alta y verificación MFA; las rutas de borrar usuario, desvincular cuentas y deshabilitar MFA están cerradas |
| `session`, `verification`, `admin_trusted_device`                                                                                                              | SELECT, INSERT, UPDATE, DELETE | Alta, consulta, rotación y revocación de sesiones, desafíos y dispositivos                                                                                |
| `categories`, `products`, `product_images`, `promotions`                                                                                                       | SELECT, INSERT, UPDATE         | Gestión con desactivación/borrado lógico y fotografías                                                                                                    |
| `promotion_products`                                                                                                                                           | SELECT, INSERT, DELETE         | Sustitución de la selección de productos de una promoción                                                                                                 |
| `image_cleanup_jobs`                                                                                                                                           | SELECT, INSERT, UPDATE, DELETE | Cola y finalización de limpieza de archivos                                                                                                               |
| `orders`, `order_pricing_state`                                                                                                                                | SELECT, INSERT, UPDATE         | Pedido y proyecciones mutables, aceptación y pago manual                                                                                                  |
| `order_items`, `order_pricing_revisions`, `order_payment_events`, `idempotency_records`, `audit_logs`, `order_whatsapp_consents`, `whatsapp_delivery_receipts` | SELECT, INSERT                 | Evidencia y registros que la aplicación no debe reescribir ni eliminar                                                                                    |
| `rate_limit_buckets`                                                                                                                                           | SELECT, INSERT, UPDATE, DELETE | Contadores distribuidos y limpieza del bloqueo de acceso                                                                                                  |
| `outbox_events`, `whatsapp_suppressions`, `operational_checks`                                                                                                 | SELECT, INSERT, UPDATE         | Encolado, leases/reintentos, bajas y estado del worker                                                                                                    |
| `owner_email_settings`                                                                                                                                         | SELECT, UPDATE                 | Lectura y mutación de la fila de configuración creada por 0019.                                                                                           |
| `drizzle.__drizzle_migrations`                                                                                                                                 | SELECT                         | Comprobación de `/readyz/`                                                                                                                                |

Se concede CONNECT a la base y USAGE a los esquemas `public` y `drizzle`. Los identificadores UUID actuales no requieren permisos de secuencias. No se concede TRUNCATE, REFERENCES, TRIGGER, CREATE, mantenimiento, membresías ni privilegios sobre tablas futuras. Una nueva migración exige revisar esta matriz y repetir las pruebas.

La migración 0017 mantiene además el trigger que rechaza UPDATE/DELETE de `order_payment_events`. El rol de aplicación carece de permisos para desactivar o reemplazar ese trigger. La auditoría y revisiones quedan protegidas por los permisos del rol; no se afirma que un administrador de PostgreSQL sea incapaz de cambiarlas.

## Preparación en un destino desechable

1. Confirmar en el plano de control Neon proyecto, rama y endpoint **directo** asignados. Usar una rama vacía o procedente de un padre sin datos de usuarios/clientes; no copiar datos personales para esta prueba. Ejecutar allí las migraciones 0000–0019 con el operador, sin seeds reales ni provisión de cuentas reales. La prueba local utiliza exclusivamente loopback y la base `guteli_test`.
2. Después de verificar el destino, marcar solo esa base con un COMMENT: `guteli-runtime-role-test:local` en local o `guteli-runtime-role-test:<br-id-asignado>` en Neon. La herramienta lee esta marca y `current_database()` antes de crear nada. Contrasta `neon.branch_id` cuando el servidor lo expone. Cuando no lo expone, el enlace rama/endpoint depende de la verificación previa en el plano de control; el COMMENT por sí solo no demuestra ese enlace.
3. Guardar un manifiesto JSON privado con `kind` (`local-test` o `neon-test`), `hostname`, `database`, `role`, `marker` y, para Neon, `branchId`. El nombre nuevo debe empezar con `guteli_runtime_test`; no se adopta ni altera un rol existente. Se rechaza la rama de producción conocida y todo endpoint pooled. Neon exige `sslmode=verify-full`, sin `uselibpqcompat=true`.
4. Guardar `RUNTIME_ROLE_OPERATOR_URL` y la ruta `RUNTIME_ROLE_TARGET_FILE` en un archivo privado fuera del repositorio. Para un LOGIN con contraseña, generar al menos 32 caracteres ASCII aleatorios mediante un gestor seguro y guardarlos en otro archivo propio con permisos `0600`; señalarlo mediante `RUNTIME_ROLE_PASSWORD_FILE`. No pegar contraseñas, URLs ni verificadores en chat, argumentos, historial o logs. Sin ese archivo se crea `PASSWORD NULL`, apropiado únicamente para las pruebas locales con autenticación trust.
5. Ejecutar únicamente sobre el destino asignado:

```sh
RUNTIME_ROLE_SECURITY_TESTS=true node --env-file=/ruta/privada/rol-prueba.env --import tsx scripts/database/provision-runtime-role.ts
```

En PostgreSQL local, el script convierte la contraseña ASCII a un verificador SCRAM-SHA-256. Neon rechaza esos verificadores precomputados: allí primero crea el rol restringido con `PASSWORD NULL` y luego inicializa su contraseña por TLS con parámetros ligados a valores locales de una transacción. El servidor ejecuta ALTER ROLE y genera su verificador. Los valores desaparecen al COMMIT/ROLLBACK; el cliente no los concatena en SQL ni imprime contraseña, verificador, URL o errores del proveedor. El proveedor recibe necesariamente la contraseña para establecerla. Este mecanismo no sustituye las políticas privadas de logs del proveedor.

Si la segunda etapa falla, queda un rol restringido sin contraseña utilizable, que debe revisarse privadamente antes de reintentar; no ejecutar ciegamente la creación otra vez. La API de reset de Neon no inicializa un rol SQL que tenga PASSWORD NULL (rechazo 422 observado). La herramienta de provisión no adopta ni rota roles existentes ni sirve como migración de producción.

Para quitar los privilegios heredados de PUBLIC, se revocan CREATE/TEMPORARY en **la base de prueba**, CREATE en ambos esquemas y EXECUTE de funciones existentes en `public`. Esto afecta a todos los roles de esa base, aunque el dueño conserva sus derechos implícitos. No ejecutar esas revocaciones sobre producción con esta herramienta. Los permisos de tablas se comprueban contra la matriz antes del COMMIT; un baseline PUBLIC que añada permisos inesperados causa rollback. No se modifican los privilegios predeterminados del operador ni se conceden permisos automáticos a tablas futuras.

Los defaults del rol limitan `lock_timeout` a 5 s, `statement_timeout` a 15 s y `idle_in_transaction_session_timeout` a 15 s, con `search_path=pg_catalog,public`. Son valores iniciales de la sesión, no límites que un cliente malicioso sea incapaz de cambiar; medirlos con los flujos y el pool reales antes de proponer su uso operativo.

## Evidencia de prueba

`tests/integration/runtime-database-role.test.ts` exige `RUNTIME_ROLE_SECURITY_TESTS=true`, conexión local y marca coincidente antes de resetear el esquema. Usa una conexión cuyo `session_user` y `current_user` son el LOGIN limitado; no simula aislamiento mediante SET ROLE desde una sesión dueña. No debe ejecutarse contra Neon con sus resets locales. El ensayo de Neon necesita un harness separado que conserve el destino asignado y los datos exclusivamente sintéticos.

```sh
RUNTIME_ROLE_SECURITY_TESTS=true DATABASE_URL_TEST=<URL-local-guteli_test> npx vitest run --config vitest.integration.config.ts tests/integration/runtime-database-role.test.ts
```

Comprueba DDL/TEMP/TRUNCATE/CREATE ROLE/SET ROLE denegados, permisos sin membresías, evidencia append-only, journal de solo lectura y ausencia de acceso a una tabla futura. Ejercita Better Auth real: provisión sintética, acceso, cambio de contraseña, MFA/TOTP, cierre y nuevo acceso MFA, revocación de otras sesiones y creación de ADMIN. Después recorre catálogo, creación/revisión del pedido, pago manual con la sesión OWNER real, auditoría y worker de correo con transporte ficticio. No manda correos ni WhatsApp reales. La autenticación trust del cluster local no demuestra el intercambio SCRAM de Neon.

El ensayo remoto del 11/11/2026 pasó con LOGIN limitado y conexión pooled en `br-calm-mud-bcf5zuc8`, base sintética nueva `guteli_runtime_repeat_test`. Validó 17 hashes previos, aplicación de 0017, 18 hashes finales y segunda migración sin cambios; Better Auth/MFA, pedido, pago/reembolso, auditoría y outbox ficticio. La aplicación recibió exclusivamente la URL limitada. Véase `docs/audits/evidence/prompt3-2026-11-11/neon-runtime-role.json`.

TLS del cliente está cifrado y su certificado autorizado con verify-full. `pg_stat_ssl` a través de PgBouncer describe el salto interno pooler/backend y devolvió false; no demuestra ausencia de TLS del cliente. El primer ensayo terminó en esa comprobación incorrecta después de completar los flujos; se corrigió el diagnóstico y se repitió todo en una base nueva, sin borrar la anterior. Los dos destinos quedan retenidos para revisión, sin datos reales.

El harness externo está fijado a esa asignación y es de una sola ejecución sobre una base vacía; no debe repetirse sobre los datos ya creados. Usa `vitest.neon-runtime.config.ts`, separado de la configuración destructiva local. Su entrada de operador es el archivo privado `/private/tmp/guteli-prompt3-neon-operator.url`; no se publica ninguna credencial. Para otro ensayo, asignar primero una base/rama vacía y revisar explícitamente los identificadores fijados en el harness. Confirmar política de expiración/revocación y recuperación antes de operación real. El cambio de conexión/roles de producción y el despliegue requieren una decisión posterior sobre resultados concretos.

## Fuentes

- [Roles de Neon](https://neon.com/docs/manage/roles): los roles SQL no reciben automáticamente la membresía administrativa de los roles creados por Console/API.
- [Privilegios de PostgreSQL 17](https://www.postgresql.org/docs/17/ddl-priv.html): derechos implícitos del propietario y privilegios heredados de PUBLIC, incluidos TEMPORARY y EXECUTE.
- [Conexión segura de Neon](https://neon.com/docs/connect/connect-securely): uso de TLS y recomendación de `verify-full`.
- [Configuración de conexiones PostgreSQL](https://www.postgresql.org/docs/current/runtime-config-client.html): límites de sentencias y espera de locks.
