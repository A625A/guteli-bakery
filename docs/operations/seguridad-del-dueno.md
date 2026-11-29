# Seguridad del dueño de Güteli

Guía iniciada el 10 y actualizada el 14 de noviembre de 2026. Complementa la [guía de operación](guia-del-dueno.md). Las correcciones de seguridad están en el código local; su publicación y la configuración real de Netlify/Neon requieren una revisión de despliegue.

## Entrar de forma segura

1. Guarda como favorito `https://guteli.netlify.app/admin`. Comprueba el dominio completo antes de escribir tu contraseña. El candado por sí solo no demuestra que una página sea de Güteli.
2. Usa tu cuenta individual. En el primer ingreso, cambia la contraseña temporal antes de configurar el autenticador. La contraseña temporal vence en 24 horas y deja de servir cuando la cambias.
3. Usa una contraseña exclusiva de al menos 14 caracteres; una frase larga o la que genere tu administrador de contraseñas funciona bien. No reutilices la del correo ni la del banco.
4. Configura el autenticador y verifica el código que muestra. El panel exige contraseña y MFA. Un navegador nuevo te pide contraseña y un código. En tu computadora personal puedes elegir **Mantener sesión iniciada** al entrar y **Recordar este dispositivo durante 30 días** al verificar el código del autenticador. Deja ambas casillas vacías en equipos compartidos.
5. Al terminar, usa **Sesiones → Cerrar esta sesión**, sobre todo en un equipo compartido. Cerrar la pestaña no equivale a cerrar la sesión.

La sesión normal vence en ocho horas. Si marcas ambas opciones, puedes cerrar el navegador y volver al panel hasta que se cumplan 30 días desde que recordaste el dispositivo. Cumplido ese plazo, ingresa de nuevo con contraseña y código. Si mantienes la sesión sin recordar el equipo, dura hasta siete días y se vuelve a pedir el código después de ocho horas desde la última verificación. Para registrar cobros, reembolsar o administrar la seguridad, confirma un código si han pasado diez minutos o si ingresaste usando la confianza del dispositivo. Una captura bancaria, un mensaje de WhatsApp o un código que te envíe otra persona no reemplazan el autenticador.

## Autenticador y códigos de recuperación

El autenticador genera códigos breves que cambian con el tiempo. Mantén tu teléfono bloqueado y su fecha/hora automáticas. No compartas el QR, la clave del autenticador ni sus códigos con soporte, clientes o proveedores.

Los códigos de recuperación permiten entrar una vez y nunca recuerdan un equipo. Guarda los códigos al configurar MFA: una copia en un administrador de contraseñas protegido y, si lo necesitas, otra impresa en un lugar cerrado. No los guardes en el mismo navegador del panel, en el chat de trabajo ni en un álbum compartido. Cada código sirve una sola vez; marca los utilizados.

Si pierdes el autenticador, elige la recuperación con código en la pantalla de verificación. Si perdiste ambos, o agotaste los códigos, contacta al responsable técnico por el canal privado que ya conoces. La aplicación no ofrece restablecimiento público por correo ni desactivación libre de MFA. No borres cuentas ni la base para volver a ejecutar `owner:create`: ese comando solo prepara el primer dueño en una instalación vacía.

La recuperación técnica sin factores requiere comprobar tu identidad por un canal independiente, bloquear el acceso comprometido, respaldar la base, preparar y probar una recuperación controlada y registrar la intervención. No se entrega acceso saltándose MFA por una solicitud recibida por WhatsApp.

## Reconocer engaños

- No entres desde un enlace que anuncie «tu cuenta se cerrará», «confirma tu pago» o «soporte necesita tu código». Abre tu favorito y revisa el panel.
- Nadie necesita tu contraseña, un código de recuperación ni tu código MFA para arreglar un pedido. Si alguien los pide, interrumpe la conversación y verifica su identidad por otro medio.
- Un cliente puede enviar comprobantes falsos o modificados. Para transferencia o depósito, entra por tu cuenta al banco y confirma que el dinero esté efectivamente recibido, con importe y moneda correctos. No uses enlaces bancarios que te envíe el cliente.
- En efectivo, registra el cobro cuando recibas el dinero. Abrir WhatsApp, seleccionar un método, aceptar el total o confirmar un pedido no significa que esté pagado.
- No marques un pago como recibido porque un correo lo afirme. Compara el pedido, la última revisión del total y el movimiento bancario. Los reembolsos también deben corresponder a un movimiento real.

## Cerrar accesos y reaccionar a una cuenta comprometida

Si sospechas que alguien conoce tu contraseña, entró al panel o cambió un pedido:

1. Desde un equipo confiable, abre tu favorito y usa **Sesiones → Cerrar todas las sesiones**. Si prefieres mantener abierta esta sesión, usa la recuperación por equipo perdido en **Seguridad de mi cuenta**. Confirma el código del autenticador. La recuperación olvida todos los dispositivos, invalida los desafíos pendientes y cierra las otras sesiones.
2. Vuelve a ingresar y cambia la contraseña. El servidor revoca las otras sesiones aunque una solicitud omita esa opción; vuelve a autenticarte si se solicita.
3. Avisa al responsable técnico por el canal privado verificado. Si no puedes entrar, contacta directamente; otra cuenta OWNER autorizada puede desactivar la cuenta afectada. Un ADMIN no puede administrar dueños.
4. Revisa con el responsable el historial de usuarios, cobros, reembolsos, precios y cambios de pedidos desde la última actividad que reconozcas. Suspende la operación afectada hasta confirmar importes y destinatarios.
5. Si se expuso el autenticador o sus códigos, informa eso expresamente: cambiar solo la contraseña no reemplaza esos factores. Su recuperación/reconfiguración requiere intervención técnica controlada.

Conserva la hora aproximada y las acciones que no reconoces. No borres registros, no reenvíes enlaces privados y no pegues contraseñas o datos de clientes en un reporte público.

## Si se pudieron exponer datos de clientes

El responsable técnico debe limitar el acceso afectado, preservar evidencia con acceso restringido y determinar qué pedidos y datos se pudieron consultar. El dueño coordina la comunicación privada con los clientes afectados y las obligaciones aplicables, con asesoría cuando corresponda. No debe afirmarse «no pasó nada» únicamente porque no existan alertas.

Comparte solo los datos mínimos para investigar. Los enlaces privados de pedidos son credenciales: quien los recibe puede consultar ese pedido y aceptar su revisión. No se publican en redes, capturas, issues ni grupos. WhatsApp no debe usarse para compartir contraseñas, datos bancarios secretos o códigos MFA.

## Contacto técnico

Utiliza el contacto privado del mantenedor acordado al entregar la tienda. Este repositorio no tiene un teléfono o correo de soporte confirmado; el dueño debe completar ese dato antes del lanzamiento. Para un defecto sin datos sensibles se puede abrir un [issue del proyecto](https://github.com/A625A/guteli-bakery/issues). Un incidente, una contraseña o un enlace privado se comunican por el canal privado, no en un issue público.

## Respaldos y recuperación

GitHub conserva código, no los pedidos ni las imágenes subidas. Que la tienda abra o que Neon responda no demuestra que haya un respaldo restaurable. El aviso por correo de un pedido tampoco reemplaza un respaldo.

Antes de operar con clientes, el responsable debe documentar dónde se guardan copias protegidas de PostgreSQL y de las imágenes de Netlify Blobs, quién puede restaurarlas, con qué frecuencia se generan y cuánto historial permiten recuperar. La configuración de Neon consultada el 10 de noviembre reportó seis horas de historial; esa ventana corta no reemplaza copias independientes y debe revisarse antes de operar. La preparación anterior para Oracle no demuestra un respaldo de Netlify/Neon.

El procedimiento de recuperación es: conservar la evidencia del incidente, elegir una copia anterior y confiable, restaurarla en una base/almacenamiento separados, comprobar pedidos e imágenes, revocar credenciales afectadas y publicar el destino recuperado solo con autorización. Debe ensayarse con datos de prueba antes del lanzamiento. Esta auditoría no ejecutó una restauración operativa ni activó borrado automático de datos.
