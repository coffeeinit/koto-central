# Central dashboard (standalone UI)

Copied unchanged from `frappe/central` -> `dashboard/` (develop branch), with two changes so it runs without a Frappe bench:

1. `vite.config.ts`: build output goes to `./dist` (was `../central/public/dashboard`); `frappeProxy` and `jinjaBootData` set to `false`; `buildConfig` removed.
2. `package.json`: `frappe-ui` is `1.0.1` from npm (was `github:frappe/frappe-ui#v1.0.1`, which fails to install here).

## Run

    npm install
    npm run dev        # http://localhost:5173/dashboard/

Open `/dashboard/` and you get the sign-in page. To see the signed-in shell, set a cookie `user_id=you@example.com` in the browser (the app reads it as the session).

## What works / what doesn't

- Layout, sidebar, routing, map view and styling render from the official source.
- Data calls (`/api/v2/method/central.api.*`) return 404. They need the real Central backend, so teams and servers stay empty.
