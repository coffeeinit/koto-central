# Central dashboard, standalone (official UI + Python backend)

    central-standalone/
      dashboard/   official frappe/central dashboard (Vue + frappe-ui)
      backend/     small FastAPI backend that serves the calls the dashboard makes

## 1. Start the backend

    cd backend
    pip install -r requirements.txt
    uvicorn app:app --port 8000 --reload

## 2. Start the dashboard (new terminal)

    cd dashboard
    npm install
    npm run dev          # open http://localhost:5173/dashboard/

## 3. Sign in

1. Go to http://localhost:5173/dashboard/login
2. Enter any email, for example jana@example.com, and click Continue.
3. The login code is always **123456** (it is also printed in the backend terminal).
4. You land on the Servers page with team "Acme Labs" and 3 sample servers.

## What the backend does

- `central.api.auth.send_code` / `verify_code`: email login. Sets the `user_id` cookie the dashboard reads as the session.
- `central.api.identity.*`: your team, profile, and capabilities.
- `central.api.servers.registry` and `list_instances`: sample servers and regions.
- Every other call returns an empty answer (`[]` or `null`), so pages show empty states.

## Changes made to the official dashboard

- `dashboard/vite.config.ts`: build output goes to `./dist`, Frappe-only options removed, and `/api` is proxied to `http://127.0.0.1:8000`.
- `dashboard/package.json`: `frappe-ui` is `1.0.1` from npm (the GitHub install fails in this setup).

## Adding your own data

Edit `backend/app.py`. Add a branch in `v2_method` for each call name (for example `central.api.servers.registry`) and return the shape from `dashboard/src/types`. Restart uvicorn with `--reload` and changes apply.
