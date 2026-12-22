# Cripto Tracker

## Desarrollo local

1. Crea un proyecto en Supabase.
2. Ejecuta el contenido de `supabase/schema.sql` en el SQL Editor del proyecto.
3. En Authentication, habilita Email y define las URL permitidas para tu sitio local y producción.
4. Copia `.env.example` a `.env` y completa la URL del proyecto y la clave publicable (o anon).
5. Ejecuta `npm install` y `npm run dev`.

La clave `service_role` nunca debe usarse en esta aplicación ni publicarse. El cliente usa la clave pública y las políticas RLS limitan las filas al usuario autenticado.

## Despliegue en Netlify

Conecta el repositorio en Netlify. `netlify.toml` define `npm run build`, el directorio `dist` y la redirección necesaria para la aplicación React. Configura `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` en las variables de entorno del sitio y vuelve a desplegar.

En Supabase Authentication, agrega el dominio de Netlify a las URL de redirección permitidas y configura la URL del sitio.

## Acceso solo para usuarios administrados

La aplicación solo muestra el formulario de inicio de sesión. Para impedir que alguien cree una cuenta por fuera de la interfaz, desactiva el registro público en la configuración de Authentication de Supabase (opción **Allow new users to sign up** / **Enable sign-ups**).

Para dar acceso a alguien manualmente:

1. En el Dashboard del proyecto, abre **Authentication > Users**.
2. Selecciona **Add user > Create new user**.
3. Ingresa el email y define una contraseña segura.
4. Si aparece la opción **Auto Confirm User**, actívala para que pueda iniciar sesión inmediatamente.
5. Guarda el usuario y entrégale sus credenciales por un canal seguro.

No insertes usuarios con SQL en `auth.users` ni pongas una clave `service_role` en el frontend. Para revocar el acceso, elimina o deshabilita el usuario desde Authentication.

## Datos y copias

Las compras, alertas y selección de dólar se guardan en Supabase por cuenta. La primera vez que una cuenta inicia sesión en este navegador, si aún no tiene datos en la nube, las compras y alertas antiguas de `localStorage` se migran automáticamente. También se puede importar el respaldo JSON existente desde la aplicación.
