# Cotejo

Control de comprobantes de pago, grupos de cobro y asistencia para negocios. En producción en **cotejo.net**.

## Cómo está hecho

- **App web:** React 18 + Vite, una sola página (`src/`). Las pantallas se cargan por partes (`React.lazy` en `src/App.jsx`).
- **Base de datos:** Supabase, proyecto **COTEJO** (`leprvnyswebmuohvvabd`). Toda acción sensible pasa por funciones RPC con RLS; la app nunca hace UPDATE directo a pagos.
- **Funciones del servidor:** `supabase/functions/` (Deno). Todas las que están publicadas en Supabase tienen su copia aquí.
- **Cambios de base de datos:** `supabase/migrations/`.
- **Publicación:** Vercel publica solo al hacer push a `main`.
- **App de iPhone:** Capacitor 6 (`ios/`, id `net.cotejo.app`).

## Correr en la Mac

```bash
npm install
cp .env.example .env.local   # URL y llave pública del proyecto COTEJO
npm run dev
```

Cuenta de prueba: `prueba@cotejo.net`, empresa "Prueba Cotejo (no usar)". La contraseña está en `.env.test.local`, que no se sube a GitHub.

## Publicar una función del servidor

```bash
supabase functions deploy <nombre> --project-ref leprvnyswebmuohvvabd
```

Las funciones públicas (webhooks, enlace de FARO) llevan `--no-verify-jwt`; revisa `verify_jwt` en el panel antes de volver a publicarlas.

## Claves

Ninguna clave va en el código. Las de las funciones están en los secretos de Supabase y la clave interna de los avisos está en el baúl (`vault`, nombre `internal_webhook_secret`).
