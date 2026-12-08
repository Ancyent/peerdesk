import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

import release_cache
import theme_maintenance
import theme_store
from database import AsyncSessionLocal
from routers import (
    auth, machines, users, turn, totp, branding, companies, locations, groups,
    tokens, api_keys, releases, team, account_settings, connect, themes,
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Mirror GitHub releases locally so no client ever has to call the GitHub
    # API (60 req/hour per source IP — shared by every client behind one NAT).
    # With a local builder owning the cache there is nothing to mirror, and a
    # loop that woke up hourly would eventually overwrite the operator's own
    # artifacts with the project's.
    # A crash mid-upload can leave a staging directory or an incoming archive
    # on the theme volume; clear the stale ones. Best effort: a missing or
    # unreadable volume must not stop the API from starting.
    try:
        await asyncio.to_thread(theme_store.sweep)
    except OSError:
        logging.getLogger(__name__).exception("theme volume sweep failed")
    # Validate installed themes again if the theme surface changed since they
    # were installed (a flagged theme is deactivated, never served broken),
    # and quarantine theme directories no row points at. Logs and carries on if
    # the database or the volume is unavailable.
    await theme_maintenance.run_startup_maintenance(AsyncSessionLocal)

    task = None
    if release_cache.mirrors_github():
        task = asyncio.create_task(release_cache.refresh_loop(), name="release-refresh")
    yield
    if task is not None:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="PeerDesk API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(machines.router)
app.include_router(users.router)
app.include_router(turn.router)
app.include_router(totp.router)
app.include_router(branding.router)
app.include_router(companies.router)
app.include_router(locations.router)
app.include_router(groups.router)
app.include_router(tokens.router)
app.include_router(api_keys.router)
app.include_router(releases.router)
app.include_router(team.router)
app.include_router(account_settings.router)
app.include_router(connect.router)
app.include_router(themes.router)


@app.get("/health")
async def health():
    return {"status": "ok"}
