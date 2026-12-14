"""FastAPI modular monolith entrypoint wiring all 13 PaySplit domain modules."""

from __future__ import annotations

import uuid
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import APIRouter, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import Settings, get_settings
from app.core.exceptions import register_exception_handlers, request_id_ctx
from app.modules.administration.auth_router import router as admin_auth_router
from app.modules.administration.ops_router import router as admin_ops_router
from app.modules.allocation.router import router as allocation_router
from app.modules.beneficiaries.router import router as beneficiaries_router
from app.modules.collections.dashboard_router import router as dashboard_router
from app.modules.collections.router import router as collections_router
from app.modules.identity.router import router as identity_router
from app.modules.kyc.router import router as kyc_router
from app.modules.ledger.router import router as ledger_router
from app.modules.notifications.service import router as notifications_router
from app.modules.payouts.router import router as payouts_router
from app.modules.reconciliation.router import router as reconciliation_router
from app.modules.rules.router import router as rules_router
from app.modules.wallets.router import router as wallets_router


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or get_settings()
    cfg.assert_sandbox_safety()

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        cfg.assert_sandbox_safety()
        yield

    application = FastAPI(
        title=cfg.app_name,
        version="0.1.0",
        openapi_url=f"{cfg.api_v1_prefix}/openapi.json",
        docs_url=f"{cfg.api_v1_prefix}/docs",
        redoc_url=f"{cfg.api_v1_prefix}/redoc",
        lifespan=lifespan,
    )
    application.state.settings = cfg

    application.add_middleware(
        CORSMiddleware,
        allow_origins=[cfg.frontend_origin],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.middleware("http")
    async def correlation_and_security_headers(request: Request, call_next) -> Response:
        rid = request.headers.get("X-Request-ID") or f"req_{uuid.uuid4().hex[:16]}"
        token = request_id_ctx.set(rid)
        request.state.request_id = rid
        try:
            response = await call_next(request)
        finally:
            request_id_ctx.reset(token)
        response.headers["X-Request-ID"] = rid
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        return response

    register_exception_handlers(application)

    api_v1 = APIRouter(prefix=cfg.api_v1_prefix)

    @api_v1.get("/health", tags=["health"])
    async def health_check() -> dict[str, str | bool]:
        return {
            "status": "ok",
            "service": cfg.app_name,
            "sandbox_mode": cfg.sandbox_mode,
        }

    for subrouter in (
        identity_router,
        kyc_router,
        dashboard_router,
        collections_router,
        wallets_router,
        beneficiaries_router,
        rules_router,
        allocation_router,
        ledger_router,
        payouts_router,
        reconciliation_router,
        notifications_router,
        admin_auth_router,
        admin_ops_router,
    ):
        api_v1.include_router(subrouter)

    application.include_router(api_v1)
    return application


app = create_app()


from fastapi.responses import RedirectResponse

@app.get("/", include_in_schema=False)
async def root() -> RedirectResponse:
    return RedirectResponse(url="https://paysplit-engbede.vercel.app/", status_code=302)
