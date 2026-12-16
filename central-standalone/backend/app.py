"""Minimal Python backend for the official Central dashboard UI.

Implements just enough of the Frappe-style API for the dashboard to sign in
and render: email login codes, the signed-in session cookie, teams, profile,
capabilities, regions and servers. Everything else returns an empty answer,
so pages render with empty states instead of crashing.

Run:  uvicorn app:app --port 8000 --reload
"""

import json
from typing import Any
from urllib.parse import parse_qsl

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

app = FastAPI(title="Central dashboard backend (dev)")

# Any login code is accepted except this one-time dev code is printed in the console.
DEV_CODE = "123456"

TEAM_NAME = "acme-labs"
TEAM_LABEL = "Acme Labs"

# In-memory state. Restarting the server resets it.
codes: dict[str, str] = {}  # email -> code
users: dict[str, dict[str, Any]] = {}  # email -> profile


# --- helpers -------------------------------------------------------------

async def params(request: Request) -> dict[str, Any]:
    """Merge query string, JSON body, and form body into one dict."""
    data: dict[str, Any] = dict(request.query_params)
    body = await request.body()
    if not body:
        return data
    try:
        parsed = json.loads(body)
        if isinstance(parsed, dict):
            data.update(parsed)
    except ValueError:
        # Form-encoded body (what frappe-ui sends for auth calls).
        data.update(parse_qsl(body.decode("utf-8", "replace")))
    return data


def current_user(request: Request) -> str | None:
    user = request.cookies.get("user_id")
    return user if user and user != "Guest" else None


def v1(message: Any) -> JSONResponse:
    """v1 responses are wrapped as {message: ...} (used by auth calls)."""
    return JSONResponse({"message": message})


def v2(data: Any) -> JSONResponse:
    """v2 responses are wrapped as {data: ...} (used by the data composables)."""
    return JSONResponse({"data": data})


# --- sample data ---------------------------------------------------------

def sample_teams(email: str) -> list[dict[str, Any]]:
    # Shape matches types/api.ts `Team` in the dashboard.
    return [
        {
            "name": TEAM_NAME,
            "label": TEAM_LABEL,
            "logo": None,
            "owner": email,
            "role": "Owner",
            "members": 1,
            "created": "2026-10-01",
            "onboarding": [],
            "status": "Active",
        }
    ]


REGIONS = [
    {"name": "mumbai", "display_name": "Mumbai", "country_code": "IN",
     "latitude": 19.076, "longitude": 72.8777, "status": "Active", "reachable": 1},
    {"name": "frankfurt", "display_name": "Frankfurt", "country_code": "DE",
     "latitude": 50.1109, "longitude": 8.6821, "status": "Active", "reachable": 1},
]

SERVERS = [
    {"name": "vm-001", "resource_id": "vm-001", "title": "app-blr-01", "team": TEAM_NAME,
     "region": "mumbai", "status": "Running", "sleep_state": "", "plan": "Standard",
     "vcpus": 2, "memory_megabytes": 4096, "disk_gigabytes": 40, "has_site": 1,
     "public_ipv4": "203.0.113.10", "creation": "2026-10-12 09:14:00"},
    {"name": "vm-002", "resource_id": "vm-002", "title": "db-blr-01", "team": TEAM_NAME,
     "region": "mumbai", "status": "Running", "sleep_state": "", "plan": "Large",
     "vcpus": 4, "memory_megabytes": 16384, "disk_gigabytes": 120, "has_site": 0,
     "public_ipv4": "203.0.113.11", "creation": "2026-10-14 11:02:00"},
    {"name": "vm-003", "resource_id": "vm-003", "title": "worker-fra-01", "team": TEAM_NAME,
     "region": "frankfurt", "status": "Stopped", "sleep_state": "", "plan": "Small",
     "vcpus": 2, "memory_megabytes": 2048, "disk_gigabytes": 20, "has_site": 0,
     "public_ipv4": "", "creation": "2026-11-28 16:40:00"},
]

CAPABILITIES = [
    "server:view", "server:create", "server:power", "server:network",
    "server:resize", "server:terminate", "server:snapshot", "server:ssh-key",
    "server:wireguard", "server:console", "cluster:view",
    "billing:view", "billing:manage", "service:view", "service:manage",
]

# Calls that return a list. Every other unknown call returns null.
EMPTY_LISTS = {
    "central.api.teams.list_team_members",
    "central.api.teams.list_team_roles",
    "central.api.identity.my_invitations",
    "central.api.servers.creations",
}


# --- auth (v1 routes: /api/method/...) -----------------------------------

@app.post("/api/method/central.api.auth.send_code")
async def send_code(request: Request):
    p = await params(request)
    email = (p.get("email") or "").strip().lower()
    if not email:
        return JSONResponse({"exc": "Email is required"}, status_code=400)
    codes[email] = DEV_CODE
    print(f"[dev] login code for {email}: {DEV_CODE}")
    return v1(None)


@app.post("/api/method/central.api.auth.verify_code")
async def verify_code(request: Request):
    p = await params(request)
    email = (p.get("email") or "").strip().lower()
    code = str(p.get("code") or "")
    if codes.get(email) != code:
        return JSONResponse({"exc": "Invalid or expired code"}, status_code=403)
    codes.pop(email, None)
    users.setdefault(email, {"full_name": email.split("@")[0].title(), "email": email})
    body = {"user": email, "csrf_token": "dev-csrf-token"}
    response = v1(body)
    # The frontend reads this cookie as the session, so it must not be HttpOnly.
    response.set_cookie("user_id", email, path="/", httponly=False, samesite="lax")
    return response


@app.api_route("/api/method/logout", methods=["GET", "POST"])
async def logout(request: Request):
    response = v1(None)
    response.delete_cookie("user_id", path="/")
    return response


# --- data (v2 routes: /api/v2/method/...) --------------------------------

@app.api_route("/api/v2/method/{method_path:path}", methods=["GET", "POST"])
async def v2_method(method_path: str, request: Request):
    email = current_user(request)
    if not email:
        return JSONResponse({"exc": "Not signed in"}, status_code=403)
    name = f"central.api.{method_path}" if not method_path.startswith("central.") else method_path
    p = await params(request)
    profile = users.get(email, {"full_name": email, "email": email})

    if name == "central.api.identity.my_teams":
        return v2(sample_teams(email))
    if name == "central.api.identity.my_profile":
        return v2({"full_name": profile["full_name"], "email": email, "user_image": None})
    if name == "central.api.identity.my_capabilities":
        return v2(CAPABILITIES)
    if name == "central.api.servers.registry":
        return v2({"team": p.get("team", TEAM_NAME), "servers": SERVERS, "sites": [], "creations": []})
    if name == "central.api.servers.list_instances":
        return v2(REGIONS)
    if name.endswith("list_notifications"):
        return v2({"items": [], "unread": 0, "has_next_page": False})
    if name in EMPTY_LISTS or name.startswith("central.billing.api.dashboard.list_"):
        return v2([])
    return v2(None)


@app.get("/health")
async def health():
    return {"ok": True}
