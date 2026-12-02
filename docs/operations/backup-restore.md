# Respaldo independiente y restauración aislada

La utilidad `scripts/backup/cli.ts` exporta PostgreSQL 17 y el almacén privado de
Netlify Blobs a un único archivo cifrado fuera de ambos proveedores. No modifica
datos del origen, no migra producción, no cambia roles y no ejecuta la aplicación
ni trabajadores de correo/WhatsApp. No sustituye las copias administradas de Neon.

El formato es independiente del respaldo Oracle anterior. Reutiliza su intención
de recuperación aislada y autenticación del archivo; no requiere Docker, una VM
Oracle ni un segundo despliegue productivo.

## Contenido, coherencia y límites

- `pg_dump --format=custom --no-owner --no-acl` captura todas las tablas,
  funciones, restricciones, secuencias y el historial Drizzle de la base. Incluye
  cuentas de la aplicación, hashes, MFA, pedidos, pagos, auditoría y outbox.
- Un manifiesto cifrado registra SHA-256/tamaño del dump, huellas de los datos de
  cada tabla, migraciones y todas las claves/metadatos/bytes de Blobs. Una
  referencia activa de `product_images` sin objeto impide declarar éxito. Si una
  clave contiene el hash de su imagen, se comprueba también ese hash.
- El exportador toma primero el bloqueo compartido de catálogo `4728519206` y
  después una transacción `REPEATABLE READ READ ONLY`. `pg_dump` importa el mismo
  snapshot que las huellas y referencias. La lista de objetos y sus ETag se
  comprueban antes/después de la copia con consistencia fuerte.
- Ese bloqueo puede hacer esperar operaciones del catálogo y checkout: utilizar
  una ventana de baja actividad. Espera del bloqueo: 5 segundos; presupuesto
  predeterminado: 120 segundos, ampliable explícitamente hasta 900. Las consultas
  y procesos nativos tienen límite; cada solicitud Blobs tiene 10 segundos. Al
  abortar se libera la conexión/bloqueo y no se publica un respaldo exitoso.
- Los escritores directos que ignoren el bloqueo de la aplicación requieren una
  ventana coordinada sin cambios. PostgreSQL y Blobs no ofrecen una transacción
  distribuida; las comprobaciones de ETag detectan cambios observables, no
  convierten ambos servicios en un snapshot atómico ante cualquier escritor.

El archivo usa AES-256-GCM con nonce aleatorio y etiqueta autenticada, mediante
`node:crypto`; no necesita paquetes nuevos. El dump y los objetos se procesan por
stream y se guardan temporalmente en directorios privados. Cada imagen está
limitada a 8 MiB; el manifiesto a 16 MiB/100 000 objetos. La restauración autentica
todo el archivo antes de interpretar o escribir su contenido en un destino.
Comprueba nombres, duplicados, tamaños y SHA-256; rechaza rutas relativas,
traversal y symlinks. El formato propio no extrae archivos tar arbitrarios.

Los archivos quedan con modo `0600`; el staging tiene `0700` y se retira al
terminar. El archivo final se publica sin sobrescribir rutas existentes. Usar
rutas absolutas canónicas; en macOS, preferir `/private/tmp` sobre `/tmp`, que es
un symlink. Reservar espacio para dump, objetos y staging cifrado/descifrado.

## Claves y secretos

Crear una clave aleatoria de 32 bytes en un directorio privado:

```sh
node --import tsx scripts/backup/cli.ts keygen --key-file /RUTA_PRIVADA/clave-respaldo
```

Guardar esa clave en un medio/canal autorizado separado del archivo y comprobar
que exista una segunda copia recuperable. No incluirla en Git, correo, logs ni
en el mismo destino independiente que el archivo. Sin ella no hay recuperación.
No usar una contraseña humana como sustituto del archivo aleatorio.

El respaldo tampoco incluye `.env`, tokens Netlify, credenciales PostgreSQL,
roles globales del servidor, ACL/propietarios ni secretos de aplicación. El
custodio debe conservar por separado los secretos necesarios, particularmente
`BETTER_AUTH_SECRET` para descifrar MFA y los secretos que validan enlaces
privados. Restaurar filas no demuestra que el ingreso MFA funcione sin ese
material. No se crean ni cambian credenciales automáticamente.

## Exportación de solo lectura

Requisitos: Node y dependencias existentes del proyecto, binarios PostgreSQL 17,
credencial de lectura suficiente para todas las tablas/secuencias del origen y
token Netlify autorizado para leer el sitio/almacén correctos. La API de Blobs
usa un token con las facultades de su cuenta; la herramienta expone al origen
solamente `list` y `get`, pero no transforma ese token en una credencial de
lectura del proveedor. Preferir una identidad de alcance mínimo disponible.

Cargar `GUTELI_BACKUP_DATABASE_URL` y `NETLIFY_BACKUP_TOKEN` desde el gestor de
secretos autorizado, sin imprimirlos ni ponerlos en argumentos de proceso. Usar
la conexión directa PostgreSQL apropiada para snapshots/exportación. Las únicas
opciones URI admitidas por el cliente nativo son `sslmode`, `channel_binding`,
`sslrootcert`, `sslcert` y `sslkey`; se rechazan opciones de redirección ambiguas.
Fuera de loopback se exige `sslmode=verify-full` antes de abrir tanto el cliente
JavaScript como pg_dump. No se permite degradar TLS con disable/prefer/allow ni
con parámetros duplicados o de compatibilidad libpq. Las pruebas trust locales
no demuestran la autenticación de un origen remoto.
Preparar un PEM de CA confiable y una ruta `sslrootcert` legible por ambos
clientes; comprobar la cadena y el hostname antes del ensayo remoto. La URI
compartida no debe usar `sslrootcert=system`: el parser pg instalado lo trata
como nombre de archivo, mientras libpq tiene convenciones propias. No resolver
un fallo de CA desactivando la validación. El transporte remoto sigue pendiente
de ensayo con esa CA y los permisos reales de lectura.
El programa elimina opciones `PG*` ambientales antes de iniciar clientes nativos.

```sh
node --import tsx scripts/backup/cli.ts backup \
  --archive /RUTA_PRIVADA/guteli-20261111.guteli \
  --key-file /RUTA_SEPARADA/clave-respaldo \
  --pg-bin /opt/homebrew/opt/postgresql@17/bin \
  --source-scope site --source-site-id ID_SITIO \
  --source-store guteli-product-images --timeout-seconds 120

node --import tsx scripts/backup/cli.ts verify \
  --archive /RUTA_PRIVADA/guteli-20261111.guteli \
  --key-file /RUTA_SEPARADA/clave-respaldo
```

Producción usa un almacén de sitio; una vista previa usa `--source-scope deploy`
y exige `--source-deploy-id ID_DESPLIEGUE`. Nunca deducir el alcance de un header
HTTP o asumir que una copia de vista previa contiene los objetos productivos.

Solo `ENCRYPTED_BACKUP_VERIFIED` confirma exportación más verificación local de
la copia cifrada. Guardar después el archivo en un medio/cuenta independiente,
con autorización y control de acceso; una copia en el mismo portátil no cubre
la pérdida de ese portátil. No hay sincronización ni borrado remoto automático.

## Restauración sobre recursos vacíos

El modo implementado exige una base local ya creada, **vacía**, en `127.0.0.1`
o `::1`, puerto explícito diferente de 5432 y nombre `guteli_restore_*`. Rechaza
servidores remotos, opciones URI, tablas, tipos, funciones, extensiones ajenas o
esquemas existentes. No incluye `DROP`, `--clean`, sobrescritura ni creación de
roles. Una restauración a una nueva rama Neon requiere un procedimiento y
autorización específicos; esta herramienta no escribe sobre Neon.

El destino Blobs debe elegirse explícitamente y llamarse `guteli-restore-*`.
Se comprueba que esté vacío y cada escritura usa `onlyIfNew`; no se abre el
almacén productivo como destino. Preferir un sitio/despliegue aislado aprobado.
La implementación real de ese proveedor requiere una prueba autorizada aparte;
el ensayo local documentado usa un adaptador sintético, sin conexión Netlify.

Cargar `GUTELI_RESTORE_DATABASE_URL` del recurso local desechable y el token del
destino aislado, manteniendo las credenciales fuera de argumentos/logs:

```sh
node --import tsx scripts/backup/cli.ts restore \
  --archive /RUTA_PRIVADA/guteli-20261111.guteli \
  --key-file /RUTA_SEPARADA/clave-respaldo \
  --pg-bin /opt/homebrew/opt/postgresql@17/bin \
  --destination-scope deploy --destination-site-id ID_SITIO_AISLADO \
  --destination-deploy-id ID_DESPLIEGUE_AISLADO \
  --destination-store guteli-restore-prueba-20261111 \
  --mode ISOLATED_EMPTY_RESTORE
```

Se comparan datos de todas las tablas, migraciones, claves, metadatos y bytes de
las imágenes al terminar. Una segunda ejecución contra el destino restaurado
se rechaza. Si falla entre la copia de Blobs y PostgreSQL, puede quedar un
destino **parcial**: conservar evidencia, no activarlo y utilizar otro par nuevo
para el siguiente intento. No existe limpieza destructiva automática.

No iniciar workers ni abrir una aplicación restaurada al público. Antes de
aceptar una recuperación revisar inventario, cuentas/MFA con sus secretos,
pedidos, evidencia de cobros, outbox pendiente y acceso a imágenes, siempre con
comercio, pagos y notificaciones deshabilitados. El programa compara datos; no
autoriza la reanudación comercial ni el envío de notificaciones restauradas.

## Ensayo y operación

El ensayo reproducible `scripts/backup/drill.ts` exige dos bases vacías con
prefijos de prueba, un puerto de loopback no predeterminado y un directorio nuevo
`/private/tmp/guteli-backup-drill-*`. Solo inicializa su origen sintético. Sus
variables son `GUTELI_DRILL_SOURCE_DATABASE_URL`,
`GUTELI_DRILL_TARGET_DATABASE_URL`, `GUTELI_DRILL_OUTPUT` y `PG_BIN_DIRECTORY`.
No usar la base compartida `guteli_test` ni una base existente como ensayo.

La evidencia del 11 de noviembre de 2026 está en
`scripts/backup/evidence/2026-11-11-local-restore.json`: PostgreSQL 17 real,
25 tablas, 18 registros de migración, 27 filas sintéticas y una imagen. Comprueba
igualdad de huellas, MFA/cuentas, outbox intacto, imágenes y origen sin cambios;
rechaza destino ocupado y ciphertext alterado. No prueba autenticación del
usuario ni capacidad/latencia de producción, transporte Netlify real, copia
fuera del equipo o disponibilidad de claves tras pérdida del equipo.

Propuesta operativa para acordar con el dueño: copia antes de cambios relevantes
y al menos semanal, conservar cuatro generaciones verificadas sin borrado
automático, revisar diariamente la fecha/resultado y repetir el ensayo aislado
periódicamente. La frecuencia define el riesgo de pedidos perdidos; no hay RPO o
RTO productivo medido. Una salida fallida o copia antigua requiere revisión; un
archivo presente sin verificación no es evidencia de recuperación.

Fuentes: [Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)
para alcance, paginación, consistencia y escritura condicional;
[pg_dump 17](https://www.postgresql.org/docs/17/app-pgdump.html) y
[snapshots exportados](https://www.postgresql.org/docs/17/functions-admin.html)
para el dump lógico consistente. Se cotejó también la API instalada
`@netlify/blobs` 11.1.8. Las guías Oracle existentes siguen describiendo otro
entorno y otro formato.

## Ejecución aprobada de FINAL PHASE 01B

La primera operación real queda preparada para aprobación. El origen PostgreSQL identificado en la auditoría es el proyecto Neon `late-mouse-14034564`, rama `br-ancient-frog-bc5lavdb` (`main`), base `guteli`. Confirmar esos datos y el endpoint directo antes de solicitar acceso. En Netlify, confirmar Project ID, región `us-east-2` y alcance `site` del store `guteli-product-images`. Inventariar los demás stores por nombre, alcance y propósito mediante la vista **Data & Storage → Blobs** o un listado autorizado de solo lectura. Registrar los stores duraderos de aplicación, incluso si la base tiene cero referencias. Si el store esperado no se lista, documentar la respuesta y el alcance del inventario. Un 401, 403 o 404 ambiguo deja el respaldo pendiente. Un store durable adicional requiere una exportación explícita y una entrada en el inventario. Identificar por separado los datos regenerables del framework.

Antes de operar, completar un registro privado de autorización con origen y lista de stores, ventana Guatemala, operador, cuenta/carpeta independiente, espacio disponible, custodios, Project ID de restauración separado, alcance de los tokens y retención. El rol PostgreSQL debe tener lectura suficiente para todas las tablas y secuencias incluidas. Usar una identidad Netlify de acceso mínimo disponible y comprobar su alcance real. El token del destino debe carecer de acceso al proyecto productivo. Si el plan o los permisos actuales impiden esa separación, registrar el bloqueo antes de crear recursos o conceder permisos. La extracción puede aumentar carga e introducir espera de catálogo y checkout. El archivo contiene datos personales y material de autenticación.

### Exportar, custodiar y recuperar la copia externa

1. Reservar espacio en un volumen local cifrado y privado. Usar el código revisado, Node 22, binarios de PostgreSQL 17 y rutas absolutas canónicas. Crear un archivo de clave nuevo con `keygen`. El dueño confirma que el segundo custodio o canal de recuperación puede leer la clave. Guardar la clave fuera del destino del archivo y de la carpeta de staging.
2. Cargar el archivo privado de origen de modo `0600` con `GUTELI_BACKUP_DATABASE_URL` y `NETLIFY_BACKUP_TOKEN`. Almacenar la CA fuera del repositorio. Completar las variables de rutas e IDs en la sesión segura. Los parámetros mostrados son rutas e identificadores, y las credenciales solo se leen desde el archivo.
3. Ejecutar en la ventana acordada. Confirmar `ENCRYPTED_BACKUP_VERIFIED`, recuentos de tablas y objetos, y luego `AUTHENTICATED_ARCHIVE_OK`. Si falla la comparación o el exportador excede la ventana, registrar el fallo y detenerse. Usar un nombre nuevo en el siguiente intento.

```bash
node --import tsx scripts/backup/cli.ts keygen --key-file "$backup_key_file"

env -u GUTELI_BACKUP_DATABASE_URL -u NETLIFY_BACKUP_TOKEN \
  node --env-file="$backup_source_env" --import tsx scripts/backup/cli.ts backup \
  --archive "$backup_archive" --key-file "$backup_key_file" --pg-bin "$pg_bin_dir" \
  --source-scope site --source-site-id "$backup_source_site_id" \
  --source-store guteli-product-images --timeout-seconds 120

node --import tsx scripts/backup/cli.ts verify \
  --archive "$backup_archive" --key-file "$backup_key_file"
shasum -a 256 "$backup_archive"
```

4. Transferir solo el archivo cifrado al destino acordado. Conservar el SHA-256 en el registro privado. Descargar o copiar el archivo nuevamente desde el destino a una ruta nueva y comparar su SHA-256 con el original. Verificar el archivo descargado con la clave recuperada del canal separado. Anotar cuándo, desde qué destino y con qué identidad se recuperó. La cuota se calcula con tamaño observado, número de generaciones y espacio libre real.

### Restaurar desde la copia recuperada

1. Crear o asignar, con aprobación, un PostgreSQL 17 nuevo que escuche solo en loopback, use un puerto distinto de 5432 y tenga una base vacía `guteli_restore_*`. El operador comprueba la identidad y el directorio de datos antes de ejecutar. Mantener el destino fuera de servidores de desarrollo compartidos y de la red pública. Crear o asignar un Project ID de Netlify aislado y un store vacío `guteli-restore-*`, con nombre nuevo para cada intento. Una restauración en Neon requiere otro procedimiento.
2. Usar un archivo privado de destino distinto con `GUTELI_RESTORE_DATABASE_URL` y `NETLIFY_BACKUP_TOKEN`. El CLI usa este mismo nombre de variable para las dos operaciones, por lo que el archivo de destino debe contener exclusivamente el token del proyecto aislado. Confirmar que el ID de destino difiere del productivo y que su cuenta carece de acceso a producción. Usar alcance `site` para este proyecto aislado.
3. Restaurar desde el archivo recuperado. Aceptar el ensayo cuando se registre `ISOLATED_RESTORE_AND_COMPARISON_OK`, el journal coincida, las huellas de filas concilien y coincidan claves, tamaños, metadatos y bytes de objetos. Registrar tiempos, tanto de recuperación externa como de restauración. Si una parte falla, preservar el destino parcial sin conectarlo a ninguna aplicación. Reintentar en un par nuevo con aprobación.

```bash
test -n "$backup_source_site_id" &&
test -n "$backup_restore_site_id" &&
test "$backup_restore_site_id" != "$backup_source_site_id" &&
env -u GUTELI_RESTORE_DATABASE_URL -u NETLIFY_BACKUP_TOKEN \
  node --env-file="$backup_restore_env" --import tsx scripts/backup/cli.ts restore \
  --archive "$backup_downloaded_archive" --key-file "$backup_key_file" \
  --pg-bin "$pg_bin_dir" --destination-scope site \
  --destination-site-id "$backup_restore_site_id" \
  --destination-store "$backup_restore_store" --mode ISOLATED_EMPTY_RESTORE
```

El dueño valida custodia y disponibilidad del material de MFA. Si se autoriza una prueba posterior con aplicación restaurada, mantenerla privada, con workers apagados, y controlar la revocación de sesiones recuperadas antes de permitir acceso. Registrar roles y ACL reconstruibles por separado. Los límites de un solo store, las diferencias de permisos y los objetos excluidos deben quedar explícitos en el acta del ensayo.

### Destinos externos sin nueva contratación

| Opción                                            | Capacidad y custodia                                                                               | Condición para usarla                                                                                                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disco externo que ya posea el negocio             | Espacio libre medido. Custodia física fuera del equipo de trabajo y desconexión después de copiar. | Mantener el archivo AES-256-GCM, guardar la clave aparte y confirmar que otro custodio puede recuperar la copia.                                                       |
| Google Drive de una cuenta autorizada del negocio | Hasta 15 GB sin pago, compartidos con Gmail y Fotos.                                               | Carpeta restringida, 2FA, cuota libre comprobada y descarga de verificación. [Cuota de Google](https://support.google.com/accounts/answer/6374270?hl=es)               |
| OneDrive de una cuenta autorizada del negocio     | 5 GB sin pago, compartidos con otros servicios de Microsoft.                                       | Carpeta restringida, 2FA, cuota libre comprobada y descarga de verificación. [Cuota de Microsoft](https://support.microsoft.com/en-us/onedrive/microsoft-storage-faqs) |

Preferir un disco existente bajo custodia separada y, si el dueño lo aprueba y hay espacio, una segunda copia cifrada en Drive o OneDrive. Las carpetas sincronizadas pueden propagar borrados. La retención debe cubrir varias generaciones y contemplar recuperación sin la cuenta de Netlify o Neon. Guardar fuera de esas cuentas la evidencia de huellas y los contactos de custodia.
