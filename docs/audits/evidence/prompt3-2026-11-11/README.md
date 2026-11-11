# Evidencia de Prompt 3

Mediciones finales locales del 11/11/2026, después de retirar el fallback que ocultaba el catálogo sin JavaScript. Los builds baseline y final compartieron versiones y variables de build; se separaron logs y roots de uploads vacíos para aislar cachés entre fixtures. PostgreSQL nativo 17, 12 productos sintéticos o catálogo vacío, HTTP loopback sin concurrencia.

Los archivos `measure.cjs.txt` y `count.cjs.txt` conservan como texto los programas realmente utilizados. Para reproducir en un destino local desechable, copiarlos a archivos privados con extensión `.cjs`, instrumentar el servidor de producción con `node --require /ruta/count.cjs ...`, y definir `PERF_QUERY_FILE`. El medidor recibe: etiqueta, escenario (`empty` u otro), origen local, archivo de conteos y JSON de salida. La preparación y los resets deben limitarse a una base de pruebas explícita; no reutilizar URLs operativas.

El contador registra clases de consultas, nunca SQL ni parámetros. Añade trabajo de instrumentación. Los percentiles proceden de 20 GET por ruta con datos y 5 sin datos; una sola muestra fría por ruta no caracteriza arranque cloud ni Web Vitals. La API fresca conserva cinco consultas y el HTML mantiene nonce y no-store.

`real-next-invalidation.json` es el ensayo previo de revalidateTag real con PATCH OWNER, precio 525 a 777 y siguiente SSR actualizado. El mecanismo de caché e invalidación no cambió al retirar el fallback; las mediciones de latencia sí se repitieron con el código final.

`production-schema.json` es una lectura del journal real, sin datos de cuentas/clientes; `neon-runtime-role.json` corresponde exclusivamente a la rama sintética; `netlify-inspection.json` contiene valores públicos/flags y límites observados sin revelar secretos. `validation.json` separa cada ensayo y los fallos intermedios corregidos.
