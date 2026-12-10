"""Canonical PaySplit API error envelope and exception handlers."""

from __future__ import annotations

from contextvars import ContextVar
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

request_id_ctx: ContextVar[str] = ContextVar("request_id", default="req_unknown")


class ApiError(Exception):
    """Structured domain/API error serialized into PaySplit's canonical error envelope."""

    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details or {}
        self.headers = headers or {}


def error_response(
    *,
    status_code: int,
    code: str,
    message: str,
    request_id: str | None = None,
    details: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    rid = request_id or request_id_ctx.get()
    resp_headers = {"X-Request-ID": rid}
    if headers:
        resp_headers.update(headers)
    return JSONResponse(
        status_code=status_code,
        content={
            "error": {
                "code": code,
                "message": message,
                "request_id": rid,
                "details": details or {},
            }
        },
        headers=resp_headers,
    )


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        rid = getattr(request.state, "request_id", request_id_ctx.get())
        return error_response(
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            request_id=rid,
            details=exc.details,
            headers=exc.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        rid = getattr(request.state, "request_id", request_id_ctx.get())
        sanitized_errors = [
            {"loc": list(err.get("loc", ())), "msg": err.get("msg", "Invalid value"), "type": err.get("type", "")}
            for err in exc.errors()
        ]
        return error_response(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code="VALIDATION_ERROR",
            message="Request validation failed.",
            request_id=rid,
            details={"errors": sanitized_errors},
        )

    @app.exception_handler(StarletteHTTPException)
    async def _handle_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        rid = getattr(request.state, "request_id", request_id_ctx.get())
        code = "RESOURCE_NOT_FOUND" if exc.status_code == 404 else "HTTP_ERROR"
        return error_response(
            status_code=exc.status_code,
            code=code,
            message=str(exc.detail),
            request_id=rid,
        )
