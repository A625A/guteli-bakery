# Evidencia de FINAL PHASE 03

## Catálogo e imágenes de producción

El 30 de noviembre de 2026 a las 23:25 de Guatemala, una consulta de solo lectura en Neon `late-mouse-14034564`, rama `br-ancient-frog-bc5lavdb` (`main`), base `guteli`, devolvió 0 categorías, productos, referencias de imágenes, promociones, vínculos de promociones y trabajos de limpieza de imágenes.

En el panel autenticado de [Netlify Blobs](https://app.netlify.com/projects/guteli/blobs), el selector del proyecto productivo `guteli` mostró únicamente tres stores bajo **Deploy stores** (`6af01faf3ab40c5c781b3538`, `6af15ba2dafe21f003f17a55`, `6af16395b3a595e8a855b534`). Cada uno tenía objetos regenerables de caché de rutas y error 500. El selector no mostró stores de sitio ni `guteli-product-images`. No se encontraron imágenes de catálogo para exportar.

El 1 de diciembre el propietario autorizó una excepción de respaldo de imágenes para la migración inicial, sujeta a repetir el inventario y constatar cero referencias y objetos de aplicación en la ventana de ejecución. Caduca con esa migración o con la primera carga de una imagen real, lo que ocurra primero. La política definitiva de recuperación de imágenes sigue abierta.

## Recuperación de PostgreSQL

Neon Free creó el snapshot productivo `snap-royal-cell-bcujracv` el 30 de noviembre de 2026 a las 23:27 de Guatemala y lo restauró sin promoverlo en `br-fancy-forest-bcws1c6a`. El origen y la rama restaurada coincidieron en el conteo y la huella de datos de las 23 tablas de aplicación. Cada registro del journal coincidió en SHA-256 y fecha con las primeras 17 entradas del candidato. La rama restaurada y el snapshot permanecen visibles dentro del mismo proyecto Neon. Este mecanismo verifica recuperación nativa y conserva un punto antes de la migración. El 1 de diciembre el propietario aceptó la recuperación nativa como mecanismo temporal para la migración inicial, sujeta a que el snapshot siga disponible y pueda restaurarse. Si el snapshot ya no está disponible o el origen cambió, preparar y verificar otro punto antes de migrar. La falta de una copia independiente implica que una caída prolongada, pérdida de acceso, eliminación del proyecto o fallo del proveedor que afecte origen y copias puede impedir recuperar la base. La solución definitiva sigue pendiente.

El proyecto de ensayo `shiny-night-27194541` está separado de producción. Su rama `staging` y la restauración del snapshot sintético coinciden en las 20 entradas del journal y sus huellas. El ensayo de aplicaciones debe usar ese entorno sintético.

## Revisión independiente del PR #4

El PR abierto apunta a `ef09325fa29200e49dbf512b47c09f1423802cc3`. La recuperación corresponde a `57dfcb6abb13b393b653c04cdaf855ddb6c41cd1`. Ambos SHA contienen el mismo árbol `drizzle/`. La revisión estática independiente identificó dos correcciones de operación:

1. Antes de migrar, ensayar en el proyecto Netlify aislado la carga de ambos paquetes como borradores con la versión fijada de la CLI. Confirmar que el deploy activo no cambia al cargar, que el ID es elegible para promoción y que los ámbitos y valores efectivos de Functions y Blobs son los previstos al promover. La variante `--prod` publica directamente y se excluye de la carga anticipada. Verificar `/readyz`, lecturas de una imagen sintética almacenada en el store de sitio y conmutación por ID. [Referencia de Netlify CLI](https://cli.netlify.com/commands/deploy/)
2. Desde el prefijo 0016, completar la matriz de permisos para el LOGIN existente y el nuevo después de aplicar 0017–0019. Verificar con el LOGIN de runtime efectivo `SELECT/INSERT` sobre `order_payment_events`, `SELECT/INSERT/UPDATE/DELETE` sobre `admin_trusted_device` y `SELECT/UPDATE` sobre `owner_email_settings`. Probar las operaciones correspondientes en el entorno sintético, incluyendo las negativas de permisos. `/readyz` por sí solo cubre el acceso a la configuración de correo y no sustituye la comprobación completa. [Matriz en el PR](https://github.com/A625A/guteli-bakery/blob/ef09325fa29200e49dbf512b47c09f1423802cc3/docs/operations/runtime-database-role.md)

## Ensayo hospedado y estado de producción

El plan Netlify de Güteli es Free. El panel mostró un solo proyecto, `guteli`, con builds detenidos y deploy activo `6af16395b3a595e8a855b534`. Los endpoints públicos `/health` y `/readyz` devolvieron HTTP 200 y la portada mostró «Modo demostración». La CLI carecía de sesión y su ticket de acceso continuaba pendiente. En la rama `staging` de Neon todavía falta un LOGIN limitado dedicado. Quedan por registrar ese LOGIN, los dos deploy IDs de ensayo y la conmutación sobre Neon, con DEMO activa y guardas comerciales en falso. Se conserva la CI aprobada para el SHA del PR. [PR #4](https://github.com/A625A/guteli-bakery/pull/4) · [CI de Node 22](https://github.com/A625A/guteli-bakery/actions/runs/46506290067)
