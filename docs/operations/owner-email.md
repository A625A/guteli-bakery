# Correo de respaldo para pedidos

En el panel, abre **Configuración → Correo de respaldo para pedidos** con una cuenta de propietario. WhatsApp sigue siendo el canal principal y el panel conserva el registro del pedido. El correo configurado aquí se usa para avisos de pedidos. Las credenciales y los mecanismos de recuperación de la cuenta siguen en **Seguridad de mi cuenta**.

## Gestionar el correo desde el panel

1. En **Confirmar mi identidad**, introduce el código de tu autenticador. La sesión dispone de diez minutos para las acciones que envían correo, verifican un código o activan los avisos.
2. En **Correo de respaldo**, escribe la dirección y selecciona **Enviar código al correo**. Si cambias la dirección desde una configuración existente, esta acción desactiva los avisos anteriores. Abre la bandeja de entrada o de correo no deseado.
3. Copia el código recibido y selecciona **Verificar correo** dentro de los 15 minutos siguientes. Si vence, solicita otro código. Cada solicitud invalida el código anterior.
4. Usa **Enviar correo de prueba** para comprobar la recepción en el mismo buzón. El contenido de prueba es fijo y carece de información de pedidos o credenciales. El panel informa de la aceptación por el proveedor.
5. Selecciona **Activar avisos**. El panel informa **En pausa** cuando la configuración está guardada y las guardas del servidor todavía impiden enviar pedidos. **Desactivar avisos** queda disponible cuando el envío está activado en la configuración, incluso durante una incidencia del proveedor.

El servidor conserva la configuración tras cerrar sesión, reiniciar o desplegar. Las operaciones por tienda se limitan a 5 solicitudes de código por hora, 10 validaciones por 15 minutos y 3 pruebas por hora en ventanas fijas. La verificación vincula la dirección con la configuración vigente del remitente y la clave de envío. Tras una rotación, el propietario debe verificar de nuevo y activar la nueva configuración.

## Preparar Resend después de la autorización

1. En el panel de Resend, añade un dominio o subdominio que pertenezca al negocio. Sigue los registros de envío que indique la consola y comprueba el estado verificado. Coordina SPF, DKIM y DMARC con el responsable del dominio. Usa una dirección de ese dominio como remitente de avisos. [Dominios verificados](https://resend.com/docs/dashboard/domains/introduction)
2. Genera una clave **Sending access** limitada al dominio verificado y guárdala en el gestor de secretos. Excluye los contextos de preview, branches, desarrollo y Preview Server. Usa variables de alcance **Functions** para el runtime. [Permisos de claves de Resend](https://resend.com/changelog/new-api-key-permissions) · [Netlify Functions y variables](https://docs.netlify.com/build/functions/environment-variables/)
3. Configura en Production del servidor `DEPLOYMENT_PLATFORM=netlify`, `EMAIL_PROVIDER=resend`, `RESEND_API_KEY` y `EMAIL_FROM`. Para los enlaces de avisos usa `EMAIL_ADMIN_ORIGIN` con el origen HTTPS autorizado, sin rutas ni parámetros. Conserva inicialmente `EMAIL_NOTIFICATIONS_ENABLED=false`, `EMAIL_PROVIDER_READY=false` y `EMAIL_TEST_CONFIRMED=false`. Retira `EMAIL_OWNER_TO` del entorno. El panel almacena la dirección que el propietario verifique.
4. Después de aprobar el remitente y una prueba real individual, configura `EMAIL_PROVIDER_READY=true` y `EMAIL_NOTIFICATIONS_ENABLED=true` en el nuevo despliegue autorizado. Con `COMMERCIAL_ORDERS_ENABLED=false` y `EMAIL_TEST_CONFIRMED=false` se pueden usar la verificación y la prueba de correo. El encargado comprueba recepción antes de habilitar correo de pedidos.
5. Para una apertura comercial autorizada, confirma el formato y enlace de administración con una prueba controlada, fija `EMAIL_SEND_AFTER` con zona horaria y un corte acordado, y configura `EMAIL_TEST_CONFIRMED=true` como aprobación operativa inicial del servicio. El envío de pedidos exige además comercio autorizado y correo verificado y activado en el panel. Los cambios de destinatario posteriores se hacen desde el panel.

La app Next exige un build de Netlify en contexto `production`. La función programada comprueba el contexto Production y que pertenezca al deploy publicado, mediante los datos que entrega Netlify. En ambos casos se exigen también las guardas del servidor. Los cambios a variables de Functions requieren un nuevo deploy. [Contexto del build](https://docs.netlify.com/build/configure-builds/environment-variables/) · [Contexto de Functions](https://docs.netlify.com/build/functions/api/)

## Outbox y diagnóstico

- La transacción del pedido crea `OWNER_ORDER_EMAIL_V2` solo cuando el destinatario verificado está activo y el pedido cae dentro de la ventana autorizada. La clave `email:order:<id interno>` sigue siendo única. El snapshot contiene referencia, modalidad, fecha, productos, método y totales al guardar. Excluye el nombre, teléfono, ubicación, notas y credenciales del cliente.
- La revisión de configuración registrada en cada evento fija la activación que lo produjo. Cambiar el correo o desactivar invalida esa revisión. Una activación posterior genera una revisión nueva y deja fuera los pedidos anteriores. El worker bloquea las filas pendientes de revisiones antiguas al volver a examinarlas. El worker anterior solo reconoce `OWNER_ORDER_EMAIL`.
- Un intento reclamado antes de una desactivación o cambio puede completar el envío a su dirección original. Cada reintento posterior pasa otra vez los controles de revisión, remitente, proveedor y destinatario. Se mantienen el cuerpo y la clave de idempotencia, con una concesión de 60 segundos. Tras cinco intentos o 23 horas desde el primero, se requiere revisión. Resend conserva la clave durante 24 horas. [Idempotencia de Resend](https://resend.com/docs/dashboard/emails/idempotency-keys)
- `ACCEPTED` significa aceptado por la API. La entrega, los rebotes y el correo no deseado se investigan en el proveedor. Si figura `UNKNOWN`, una solicitud pudo haberse aceptado antes del bloqueo. Consulta el detalle del pedido y los registros de Resend antes de intervenir. Los diagnósticos del proveedor se mantienen fuera de la auditoría de la aplicación.
- Si se cae el proveedor, los pedidos ya guardados siguen en el panel. El correo de respaldo no confirma que el cliente haya escrito por WhatsApp, que se aceptó el pedido ni que se recibió un pago.

[Procedimiento de migración y rollback](despliegue-owner-settings.md)
