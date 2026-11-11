# Preparación de Güteli para Prompt 3

Objetivo: completar la ingeniería pendiente sobre `2f3946c`, conservando las últimas correcciones de seguridad y sin desplegar ni modificar producción.

## Límites

- No repetir aprovisionamiento inicial, integración delivery, pagos manuales ni auditoría completa ya entregados.
- Producción: solo lectura de Git, esquema/journal, metadatos de infraestructura y navegación pública normal. Sin migraciones, cambios de roles/credenciales/red, despliegue, comercio real o notificaciones reales.
- Pruebas destructivas y de recuperación: bases locales desechables o rama Neon aislada sin datos de aplicación, con destinos explícitos.
- Conservar fotos, capturas, evidencia y cambios ajenos. Commit local explícito, sin push ni reescritura de historia.

## Trabajo

1. **Preservación y reconciliación.** Copia privada y SHA-256 de los 38 archivos locales iniciales, parche e índice. Comparar el SHA remoto con HEAD y los deltas de Prompt 4. Crear rama local de preparación y vigilar cambios concurrentes antes de cada integración/commit.
2. **Permisos de runtime.** Inventariar operaciones por tabla. Rol LOGIN sin privilegios DDL, membresías ni ownership; evidencia financiera/auditoría append-only. Probar login real, MFA, catálogo, pedidos, cobros y outbox bajo ese rol en PostgreSQL local y Neon aislado. Conservar migrador separado; no aplicar grants operativos.
3. **Recuperación independiente.** Exportar dump PostgreSQL con snapshot y objetos/metadata Blobs, manifiesto y hashes en archivo cifrado. Validar antes de restaurar; exigir destinos vacíos y aislados. Probar restauración sintética y comparar esquema, filas e imágenes. Preparar operación de Netlify/Neon sin asumir que Git o seis horas de historial sean un backup.
4. **Rendimiento.** Medir navegación pública actual y baseline local. Cachear únicamente DTO público entre solicitudes, conservando el modo dinámico de nonce. Invalidar tras commit de catálogo/stock, limitar edad y respetar fronteras de promociones. API de precios y checkout siguen leyendo datos autoritativos. Añadir loading accesible y medir después con las mismas condiciones.
5. **Preparación operativa.** Consultar journal real 0000–0016, validar 0017 en destino aislado, comparar hashes, plan de recuperación/roll-forward. Inspeccionar deployment/variables/Blobs/función programada cuando el acceso disponible lo permita. Mantener demo visible y `COMMERCIAL_ORDERS_ENABLED=false`, además de pagos online/notificaciones deshabilitados.
6. **Validación y entrega.** Unitarias, PostgreSQL, seguridad/MFA/pagos, navegador representativo, build, TypeScript, ESLint, auditoría de dependencias y preflight. Registrar cantidades y limitaciones reales, separar configuración validada de pendiente. Revisión independiente final y commit solo de archivos completados/probados.

## Foco de revisión

- Invalidación posterior al commit no debe convertir un pedido guardado en un error que invite a duplicarlo.
- Cache público no debe conservar una oferta vencida, esconder un producto desactivado indefinidamente ni incluir sesión/datos privados.
- Rol restringido debe cubrir limpieza de autenticación y locks de MFA, sin permitir editar evidencia financiera ni hacer DDL.
- Restore debe rechazar destino ocupado, objetos truncados, manifiestos manipulados, rutas/symlinks y claves erróneas antes de modificarlo.
- Una URL directa heredada, una rama Neon equivocada o un deploy preview no deben acceder a recursos operativos durante pruebas.

La solicitud detallada del usuario autoriza esta implementación y sus pruebas aisladas; la aplicación de cambios de producción queda para una autorización posterior sobre pasos y destinos concretos.
