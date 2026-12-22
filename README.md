# Cripto Tracker

Aplicación web para seguir un portafolio de criptomonedas, registrar compras, definir alertas y consultar la valuación aproximada en dólares y pesos argentinos. La interfaz está en español y usa una paleta oscura inspirada en Binance.

La aplicación es una SPA de React. Supabase proporciona autenticación y almacenamiento persistente; los precios de mercado y las cotizaciones del dólar se consultan desde APIs públicas.

## Contenido

- [Funcionalidades](#funcionalidades)
- [Tecnologías](#tecnologías)
- [Estructura del proyecto](#estructura-del-proyecto)
- [Requisitos](#requisitos)
- [Configurar Supabase](#configurar-supabase)
- [Desarrollo local](#desarrollo-local)
- [Despliegue en Netlify](#despliegue-en-netlify)
- [Modelo de datos y comportamiento](#modelo-de-datos-y-comportamiento)
- [Respaldo y migración](#respaldo-y-migración)
- [APIs externas](#apis-externas)
- [Seguridad](#seguridad)
- [Comandos](#comandos)
- [Solución de problemas](#solución-de-problemas)

## Funcionalidades

### Portafolio

- Registra cada compra como un lote independiente, con símbolo, cantidad y precio de compra opcional en USDT.
- Agrupa los lotes por criptomoneda y calcula cantidad total, costo promedio ponderado y resultado de la posición.
- Muestra precio actual, variación en 24 horas, valor de mercado en USD y estimación en ARS.
- Permite elegir la referencia del dólar: Blue, MEP (`bolsa`) o Cripto.
- Incluye un gráfico de distribución del portafolio y minigráficos de precios.

El costo promedio y el resultado consideran los lotes que tienen un precio de compra informado. Los lotes sin costo se incluyen en la cantidad y en el valor actual, pero no en el cálculo de ganancia o pérdida invertida.

### Alertas

- Por precio: se activa cuando el precio alcanza o permanece por debajo/encima del valor definido.
- Por variación de 24 horas: permite definir una caída o una suba porcentual.
- Por rendimiento de posición: compara el precio actual con el costo promedio registrado.
- Cada alerta tiene un período de espera configurable antes de volver a notificar.
- Las alertas se revisan cada 30 segundos mientras la aplicación está abierta. Si la condición sigue cumpliéndose, pueden repetirse una vez vencido el período de espera.
- Puede mostrar una notificación del navegador y emitir un sonido. Para las notificaciones del sistema, el usuario debe conceder permiso al navegador.
- Una Supabase Edge Function revisa las alertas cada minuto, aunque la aplicación esté cerrada, y envía email al titular de la alerta mediante Resend y avisos al webhook de Discord configurado.
- Los avisos de email y Discord se guardan en una cola privada y los envíos fallidos se reintentan en las siguientes ejecuciones.
- Las notificaciones del navegador y el sonido siguen requiriendo que la aplicación esté abierta.

### Cuentas y persistencia

- Inicio de sesión con email y contraseña.
- No hay registro de cuentas desde la interfaz: las cuentas se administran desde Supabase.
- Compras, alertas y preferencia del dólar guardadas en Supabase por usuario.
- Políticas RLS para que cada cuenta solo pueda consultar y modificar sus propias filas.
- Importación y exportación del portafolio en JSON.

## Tecnologías

- React 18 y JavaScript (ES modules).
- Vite 5 para desarrollo y compilación.
- Supabase Auth y PostgreSQL para autenticación y persistencia.
- Recharts para los gráficos.
- Binance Spot REST API para precios y velas de mercado.
- DolarAPI para la referencia de cotización en ARS.
- Supabase Edge Functions, Cron y Vault para el procesamiento periódico y seguro de alertas.
- Resend y Discord Webhooks para las notificaciones en segundo plano.
- Netlify para hosting estático (opcional).

## Estructura del proyecto

```text
.
├── index.html                 # Documento HTML y punto de montaje de React
├── netlify.toml               # Build, carpeta publicada y fallback de SPA
├── package.json               # Dependencias y comandos npm
├── src/
│   ├── App.jsx                # Autenticación, portafolio, alertas y vistas
│   ├── main.jsx               # Montaje de React y estilos globales
│   ├── styles.css             # Tema visual y estilos responsivos
│   └── supabase.js            # Cliente Supabase desde variables de entorno
└── supabase/
    ├── config.toml            # Configuración de la Edge Function
    ├── cron.sql               # Ejecución cada minuto y limpieza de avisos antiguos
    ├── functions/
    │   └── process-alerts/
    │       └── index.ts       # Evaluación y entrega de alertas en segundo plano
    └── schema.sql             # Tablas, RLS, cola y funciones de alertas/importación
```

## Requisitos

- Node.js 18 o posterior y npm.
- Un proyecto de Supabase.
- Para ejecutar la aplicación localmente, las variables de entorno de Supabase descritas abajo.

## Configurar Supabase

### 1. Crear las tablas y políticas

1. Crea un proyecto en Supabase.
2. Abre **SQL Editor** en el Dashboard.
3. Ejecuta el contenido completo de [`supabase/schema.sql`](./supabase/schema.sql).

El esquema crea:

| Tabla / función | Propósito |
| --- | --- |
| `purchases` | Lotes de compra del usuario. |
| `alerts` | Condiciones y tiempos de espera de las alertas. |
| `alert_notifications` | Cola privada de notificaciones email/Discord con estado y reintentos por canal. |
| `user_settings` | Preferencias de la cuenta, incluida la cotización del dólar. |
| `replace_portfolio(p_purchases, p_alerts)` | Reemplaza compras y alertas al importar un respaldo, dentro de una transacción. |
| `enqueue_alert_notification(...)` | Aplica el tiempo de espera de forma atómica y encola un aviso para la Edge Function. |

El script activa RLS, crea políticas por `auth.uid()` y otorga a `authenticated` los permisos de tabla necesarios. Los `GRANT` permiten operar sobre las tablas; RLS sigue limitando las filas al usuario autenticado.

Si las tablas ya existían, vuelve a ejecutar el esquema actualizado o, para reparar específicamente los permisos, corre en el SQL Editor:

```sql
grant usage on schema public to authenticated;
grant select, insert, update, delete
  on table public.purchases, public.alerts, public.user_settings
  to authenticated;
```

### 2. Configurar Authentication

En **Authentication**:

1. Habilita el proveedor **Email**.
2. Desactiva **Allow new users to sign up** para impedir registros públicos. Desactiva también **Allow anonymous sign-ins** si está habilitado.
3. Configura la URL del sitio y las URL permitidas de redirección para desarrollo y producción.
4. Si se exige confirmar el email, confirma manualmente la cuenta creada antes de iniciar sesión.

La aplicación solo muestra el formulario de inicio de sesión. Eliminar el botón de registro no bloquea por sí solo el endpoint público de registro de Supabase: es necesario desactivar también la opción de registro en el Dashboard.

### 3. Crear usuarios manualmente

Para dar acceso a una persona:

1. En el Dashboard del proyecto, abre **Authentication > Users**.
2. Elige **Add user > Create new user**.
3. Ingresa su email y define una contraseña segura. El email es el identificador que se ingresa en el formulario de acceso.
4. Activa **Auto Confirm User**, si aparece, para permitir el inicio de sesión inmediatamente.
5. Guarda el usuario y entrégale sus credenciales por un canal seguro.

No insertes usuarios directamente en `auth.users` con SQL: usa la administración de Authentication. Para revocar el acceso, elimina o deshabilita la cuenta desde ese panel.

### 4. Obtener las credenciales públicas

En la configuración/API del proyecto, copia:

- Project URL.
- Publishable key o la clave `anon` heredada.

La clave debe ser la clave pública del cliente. **Nunca uses `service_role` en el navegador, en Netlify ni en un archivo `.env` del frontend.**

### 5. Activar las alertas en segundo plano

1. En **Database > Extensions**, habilita `pg_cron`, `pg_net` y Vault. En **SQL Editor**, ejecuta el `supabase/schema.sql` actualizado para crear la cola privada de notificaciones y su función de coordinación.
2. Vincula el proyecto con Supabase CLI y despliega la función:

   ```bash
   supabase link --project-ref tu-project-ref
   supabase functions deploy process-alerts
   ```

3. En Resend, verifica el dominio/remitente que se usará. Crea un webhook entrante en el canal de Discord elegido. Genera un valor aleatorio fuerte para `CRON_SECRET`; el mismo valor se guarda en Supabase Functions y en Vault.
4. Configura los secretos de la Edge Function (no son variables `VITE_` y nunca deben añadirse al frontend):

   ```bash
   supabase secrets set CRON_SECRET="secreto-aleatorio" RESEND_API_KEY="re_..." RESEND_FROM_EMAIL="Cripto Tracker <alertas@tu-dominio.com>" DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/..."
   ```

   `DISCORD_WEBHOOK_URL` apunta a un único canal compartido; el correo se envía al email de la cuenta propietaria de cada alerta.
5. En **Vault**, crea dos secretos con estos nombres exactos:

   | Nombre | Valor |
   | --- | --- |
   | `project_url` | URL del proyecto Supabase, por ejemplo `https://abc123.supabase.co`. |
   | `cron_secret` | El mismo valor configurado como `CRON_SECRET` en el paso anterior. |

6. Ejecuta `supabase/cron.sql` en **SQL Editor**. El script programa la función cada minuto y elimina diariamente los avisos entregados que tengan más de 90 días. Los avisos pendientes no se eliminan.
7. Revisa **Edge Functions > process-alerts > Invocations** y `cron.job` en SQL Editor para confirmar que las ejecuciones y el calendario están activos.

La función valida `CRON_SECRET` porque su endpoint no usa la validación JWT estándar de Supabase (`verify_jwt = false` en `supabase/config.toml`); no publiques ese secreto. La tabla `alert_notifications` no tiene políticas para `authenticated` y solo la función del servidor accede a ella.

## Desarrollo local

1. Copia la plantilla:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Completa `.env` con los datos del proyecto:

   ```dotenv
   VITE_SUPABASE_URL=https://tu-proyecto.supabase.co
   VITE_SUPABASE_ANON_KEY=tu-clave-publica
   ```

3. En las URL permitidas de Supabase Auth, agrega el origen local, normalmente `http://localhost:5173`.
4. Instala dependencias y ejecuta Vite:

   ```bash
   npm install
   npm run dev
   ```

Abre la URL que informa Vite. Si faltan las variables de entorno, la aplicación mostrará un aviso de configuración. Vite lee las variables al iniciar; vuelve a iniciar el servidor después de modificar `.env`.

## Despliegue en Netlify

1. Conecta el repositorio a un sitio de Netlify.
2. Configura estas variables en las variables de entorno del sitio:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
3. Despliega el sitio. [`netlify.toml`](./netlify.toml) configura `npm run build`, publica `dist` y redirige rutas de la SPA a `index.html`.
4. En Supabase Auth, configura como URL del sitio el dominio de Netlify y agrega ese dominio a las URL de redirección permitidas.

Las variables con prefijo `VITE_` se incorporan al bundle del navegador durante el build. La URL y la clave pública pueden estar en el cliente porque RLS protege los datos; no pongas secretos ni claves `service_role` allí. Si cambias variables en Netlify, vuelve a desplegar.

## Modelo de datos y comportamiento

### Compras y posiciones

Cada fila de `purchases` representa una compra individual. Una posición se calcula agrupando las compras por símbolo. “Quitar” una posición elimina todos sus lotes de ese símbolo.

### Precios y valuación

Los precios cripto se consultan contra pares `SIMBOLOUSDT`. El total en ARS es una estimación: valor del portafolio en USDT multiplicado por el precio de venta (`venta`) de la cotización seleccionada en DolarAPI. No contempla comisiones, impuestos ni diferencias entre USDT y USD.

### Alertas

Supabase Cron invoca `process-alerts` cada minuto. La función consulta precios de Binance, evalúa los tres tipos de alerta y encola los disparos usando `alerts.last_fired_at` para hacer cumplir el tiempo de espera incluso si la aplicación está cerrada. La columna `browser_last_fired_at` conserva por separado el tiempo de espera de las notificaciones del navegador y evita que esas notificaciones bloqueen el procesamiento del servidor. Cada canal tiene estado de entrega separado: si Resend o Discord falla, ese envío se reintenta sin reenviar por el otro canal cuando ya se confirmó. Los disparos entregados se conservan 90 días. El historial visual del navegador es temporal.

## Respaldo y migración

- **Exportar JSON** descarga las compras, alertas y preferencia del dólar de la cuenta actual.
- **Importar JSON** valida el archivo y **reemplaza** las compras y alertas actuales de esa cuenta; no combina los datos. La sustitución se realiza mediante la función SQL `replace_portfolio`.
- La primera vez que una cuenta inicia sesión en un navegador, si no tiene compras ni alertas en Supabase, la aplicación intenta migrar las claves antiguas `holdings` y `alerts` de `localStorage`. Las elimina del navegador solo después de completar la migración.
- La migración automática no fusiona datos locales con un portafolio remoto existente. Si ya hay datos en Supabase, exporta/importa manualmente el JSON local si necesitas conservarlo.

## APIs externas

| Servicio | Uso | Autenticación |
| --- | --- | --- |
| [Binance Spot REST API](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints) | Validar símbolos, consultar precio y variación de 24 h, y obtener hasta 24 velas horarias. | No requiere clave en esta aplicación. |
| [DolarAPI](https://dolarapi.com/) | Consultar la cotización Blue, MEP (`bolsa`) o Cripto. Se actualiza cada cinco minutos. | No requiere clave en esta aplicación. |

La disponibilidad de estas funciones depende del acceso de red y de los límites o cambios de las APIs públicas.

## Seguridad

- La sesión y el acceso a la base de datos se realizan con Supabase Auth.
- Las políticas RLS comparan `user_id` con `auth.uid()` en las tres tablas.
- El cliente necesita la clave pública/`anon`, no la clave `service_role`.
- La Edge Function usa `service_role` solo en el servidor; Resend, Discord y `CRON_SECRET` se guardan como secretos de Functions/Vault.
- `alert_notifications` tiene RLS habilitado sin políticas de acceso para usuarios autenticados.
- Mantén desactivados el registro público y el acceso anónimo si solo deben entrar las cuentas administradas.
- Las credenciales reales no deben guardarse en el repositorio. `.env` está ignorado por Git; `.env.example` contiene solo nombres y valores de ejemplo.

## Comandos

```bash
npm install     # Instala dependencias
npm run dev     # Inicia el servidor de desarrollo de Vite
npm run build   # Genera la aplicación de producción en dist/
```

## Solución de problemas

| Síntoma | Revisión |
| --- | --- |
| Aviso de variables Supabase faltantes | Comprueba los nombres en `.env` o en Netlify y reinicia/re-despliega después de modificarlos. |
| `permission denied for table user_settings` | Ejecuta los `GRANT` de la sección [Configurar Supabase](#configurar-supabase); no desactives RLS. |
| Error de acceso a datos o RLS | Confirma que ejecutaste el esquema completo, que el usuario inició sesión y que las políticas RLS y permisos están presentes. |
| Email o contraseña rechazados | Comprueba las credenciales en Authentication. Si Supabase exige confirmación, confirma el usuario desde el Dashboard. |
| El usuario puede registrarse desde fuera de la aplicación | Desactiva **Allow new users to sign up** y **Allow anonymous sign-ins** en Authentication. |
| No aparecen compras antiguas | La migración automática solo ocurre si las tablas de compras y alertas remotas están vacías. Usa el respaldo JSON para una importación manual. |
| No carga el precio de una moneda | Comprueba que Binance tenga el par `SIMBOLOUSDT` y que la API pública sea accesible desde la red. |
| No se reciben avisos del sistema | Mantén la pestaña abierta y habilita las notificaciones del navegador. |
| No llegan emails o avisos a Discord | Comprueba los secretos de Functions, el remitente verificado de Resend, la URL del webhook y las invocaciones de `process-alerts`. Revisa también que `cron.job` contenga `process-crypto-alerts`. |
