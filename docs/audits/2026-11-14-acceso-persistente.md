# Acceso persistente y dispositivos del panel

Implementación y ensayos del 14 de noviembre; validación y revisión de dependencias el 17 de noviembre y ajuste del plazo de sesión el 29 de noviembre de 2026.

La preparación de seguridad, catálogo, backups y rol limitado del commit d0f4f610 está integrada por fast-forward en main local. Esta entrega agrega persistencia opcional y administración de dispositivos con Better Auth 1.7.18. El archivo local prompt3-production-testing.md contiene una copia del encargo del usuario y se conserva fuera del cambio. El procedimiento de producción vigente para este release está en [despliegue-acceso-persistente.md](../operations/despliegue-acceso-persistente.md).

## Comportamiento

| Opción                                     | Plazo y comprobación                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Sin marcar persistencia                    | Cookie de sesión del navegador y vencimiento absoluto de ocho horas en PostgreSQL                                        |
| Mantener sesión iniciada                   | Hasta siete días sin dispositivo recordado. Con ambas opciones, hasta el vencimiento original de la confianza de 30 días |
| Sesión persistente sin dispositivo vigente | Al superar ocho horas desde MFA se exige otro código y se conserva el vencimiento original de la sesión                  |
| Recordar dispositivo                       | Selección expresa durante un desafío TOTP real de ingreso, con plazo absoluto de treinta días                            |
| Nuevo ingreso con dispositivo recordado    | Exige contraseña y reconoce la cookie firmada sin generar MFA reciente ni reiniciar el plazo de 30 días                  |
| Cobros, devoluciones y seguridad           | Exigen MFA real dentro de los últimos diez minutos, comprobado de nuevo tras los locks correspondientes                  |
| Recuperación con backup code               | Conserva su uso único y permite recuperar acceso. Pedir confianza de dispositivo en esa operación se rechaza             |
| Salir                                      | Revoca la sesión en PostgreSQL. El dispositivo puede seguir recordado y se exige contraseña en el siguiente ingreso      |
| Olvidar dispositivo                        | Revoca la confianza nativa y el registro de aplicación y cierra las sesiones vinculadas                                  |
| Cerrar otras sesiones                      | Invalida desafíos pendientes y otras sesiones y dispositivos, conservando la sesión y el dispositivo actuales            |
| Recuperar equipo perdido                   | Mantiene la sesión que verificó MFA, cierra las demás y elimina toda confianza de dispositivos                           |
| Contraseña, cambio de rol o desactivación  | Revoca sesiones, desafíos y dispositivos afectados mediante la política de credenciales existente                        |

Las casillas parten desmarcadas. La interfaz Seguridad de mi cuenta muestra sesiones y dispositivos del usuario, fechas y la sesión actual. Los nombres de navegador ayudan a reconocerlos y nunca autorizan acceso. Se añadieron controles de confirmación TOTP en pagos, administración de usuarios y seguridad. Las funciones de recuperación pública y desactivación de MFA siguen sujetas a la política existente.

## Controles y riesgos

La aplicación coteja el identificador de sesión, el usuario, el digest de la cookie de confianza, el registro propio y la verificación nativa vigente. Better Auth firma y rota el identificador de confianza. La rotación conserva el límite original de treinta días. El cliente utiliza cookies HttpOnly, Secure en producción y SameSite. No almacena tokens en localStorage.

Las cookies de sesión y confianza son credenciales portadoras. Quien robe una sesión válida puede utilizar su acceso ordinario hasta que venza o se revoque. La confianza robada sola exige además la contraseña. Robar ambas cookies, o controlar el equipo desbloqueado, permite actuar dentro de sus permisos. MFA reciente limita las acciones sensibles y puede seguir vigente hasta diez minutos después de una verificación real. El propietario debe proteger su computadora y utilizar la recuperación ante pérdida. No se vincula la identidad a IP o User-Agent.

La lista de sesiones expone identificadores para revocación y datos de presentación. Se elimina el token de la respuesta nativa de listado. Las mutaciones verifican Origin, pertenencia, estado de cuenta y MFA reciente. La emisión y revocación se coordinan con el lock de usuario y la versión de credenciales para impedir que un login o desafío anterior restaure acceso tras una revocación. Se conserva el control de intentos distribuido y el bloqueo del autenticador. La confirmación desde una sesión existente también tiene presupuesto por cuenta.

## Migración y permisos

0018_admin_trusted_devices agrega admin_trusted_device y las columnas persistent y trusted_device_id en session. La eliminación de un dispositivo elimina por FK sus sesiones vinculadas. Las sesiones preexistentes reciben persistent=false y trusted_device_id=null. El registro queda con 19 migraciones. La matriz del runtime incorpora SELECT, INSERT, UPDATE y DELETE para admin_trusted_device.

Se probó el avance de 18 a 19 migraciones con una sesión sintética anterior. Conservó sus fechas y MFA, mantuvo la política corta y la segunda ejecución conservó el journal. Producción requiere aplicar 0017 y 0018 antes de desplegar este release.

## Verificación

El 29 de noviembre se repitieron las suites completas unitarias (489 aprobadas) y de integración (305 aprobadas) con Next.js 16.4.6, Node 23.9 local y PostgreSQL 17 desechable. La prueba de acceso comprueba el día 29, el vencimiento al día 30 y que volver a iniciar sesión no extiende la confianza. Las cuatro pruebas de autenticación de Chromium, la prueba de privacidad sobre el build de producción, TypeScript, ESLint, el preflight sintético y el escaneo de 36 archivos del cliente pasaron. El 17 de noviembre se usó Node 22, la versión mayor configurada en Netlify.

Validación del 17 de noviembre en macOS ARM64 con Node 22.23.5, Next.js 16.4.6, Better Auth 1.7.18 y PostgreSQL 17 local desechable:

- Suite unitaria: 489 pruebas, 72 archivos, 24.72 s.
- Suite completa de integración: 305 pruebas, 38 archivos, 250.36 s. Incluye los 26 casos de persistencia, rol limitado real, matriz de rutas, concurrencia, pagos, outbox y caché.
- Navegador Chromium: 47 pruebas aprobadas en 4.9 min, con un caso de demo separado por configuración. Selección: admin-auth, admin-users, admin-catalog, admin-orders, admin-shell, manual-payment, checkout-summary, menu, delivery-map y health. Incluye cerrar y relanzar el proceso Chromium con su perfil real, reconocer el dispositivo, exigir TOTP reciente y recuperar un equipo perdido. No se presenta este resultado como una ejecución completa de los 126 casos históricos del repositorio.
- ESLint sin errores ni advertencias y preflight con valores sintéticos de configuración Netlify aprobados.
- Upgrade de 18 a 19 migraciones: preservó vencimiento y MFA de una sesión antigua, asignó persistent=false y fue idempotente.
- Restauración del 14/11: 26 tablas, 19 migraciones, 31 filas y una imagen sintética con fingerprints iguales; rechazó destino no vacío y archivo manipulado. Incluyó sesiones persistentes y las dos representaciones de confianza del dispositivo. No prueba transporte real de Blobs ni custodia externa.

La revisión descubrió y corrigió una comparación SQL TEXT/UUID en los joins de confianza nativa; las pruebas posteriores verificaron denegación explícita en vez de aceptar errores 500. Se corrigió una fecha fija vencida en la prueba de caché y se dio tiempo a la primera compilación de la ruta de confirmación local sin retirar sus aserciones. Los ensayos previos interrumpidos o fallidos no se cuentan como aprobados. Los resultados de Neon, backup con Blobs sintéticos y rendimiento de catálogo de la preparación anterior se conservan en el [informe de Prompt 3](2026-11-11-prompt3-readiness.md). La nueva migración y autenticación requieren aceptación posterior en el entorno publicado.

## Dependencias

La consulta de npm del 17 de noviembre detectó dos avisos moderados de Next.js y el aviso alto GHSA-fc5q-39xc-vjpf de picomatch, propagado a herramientas de desarrollo y a su inclusión como dependencia peer de Better Auth. Se actualiza Next.js y eslint-config-next de 16.4.2 a 16.4.6. La aplicación usa unstable_cache para catálogo público; no activa Cache Components ni usa next/root-params o funciones con la directiva use cache, condiciones de los dos avisos. Aun así se adopta el parche oficial. [Aviso de caché exterior](https://github.com/advisories/GHSA-mfr8-8qww-v76h), [aviso de caché anidada](https://github.com/advisories/GHSA-vc7v-qv4w-wrv8).

Picomatch no dispone de versión corregida según el [aviso vigente](https://github.com/advisories/GHSA-fc5q-39xc-vjpf). La auditoría del 17 de noviembre informó 16 paquetes con severidad alta en el árbol completo y 5 con --omit=dev: Better Auth declara Vitest como peer, por lo que npm también incluye su cadena Vite/tinyglobby/picomatch en ese cálculo. No se encontró importación directa en src, scripts o netlify que acepte patrones del cliente. Esta evaluación limita la exposición observada; no equivale a una auditoría de dependencias limpia. Los dos avisos moderados de Next.js ya no aparecen. No se fuerza un downgrade de Vite, Vitest o TypeScript ESLint para ocultar el aviso. Mantener builds sobre código revisado y seguir el parche del proveedor antes de la aceptación de lanzamiento.

El 29 de noviembre npm audit devolvió cero avisos para el lockfile final. El resultado describe lo informado por el registro en esa fecha. Se conserva también la evidencia anterior.

## Publicación y producción

El push directo autorizado llevará [skip netlify] en el último commit. Netlify documenta que esa marca cubre todos los commits del mismo push. La comprobación del 17/11 confirmó el deploy 6af16395b3a595e8a855b534 de 3d6af9773f3610d2a2e05bd5aabc8c6b4d97e76b, con publicación automática activa. El commit remoto anterior 2f3946c ya contiene [skip netlify] y no fue desplegado, evidencia adicional del comportamiento efectivo. El 29/11, antes de publicar, Netlify seguía mostrando ese mismo despliegue activo. La comprobación posterior debe verificar que siga vigente. [Documentación oficial](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/#skip-a-deploy)

El orden autorizado por etapas está detallado en el runbook. Los pendientes operativos incluyen aislamiento de secretos de previews, backup externo verificable y transporte real de Blobs, migración y credencial limitada de producción, despliegue del SHA aprobado, aceptación privada del dueño y prueba de Resend autorizada. Los flags de demo y proveedores permanecen con los valores seguros solicitados.
