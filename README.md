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

En Supabase Authentication, agrega el dominio de Netlify a las URL de redirección permitidas y configura la URL del sitio. El registro requiere confirmar el email si esa opción está habilitada en Supabase.

## Datos y copias

Las compras, alertas y selección de dólar se guardan en Supabase por cuenta. La primera vez que una cuenta inicia sesión en este navegador, si aún no tiene datos en la nube, las compras y alertas antiguas de `localStorage` se migran automáticamente. También se puede importar el respaldo JSON existente desde la aplicación.
