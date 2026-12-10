"""Admin authentication, portal-scoped reset, and admin settings routes (/api/v1/admin/auth/*, /admin/settings/*)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.rate_limit import enforce_rate_limit
from app.core.security import hash_password, validate_strong_password, verify_password
from app.db.session import get_app_settings, get_db_session
from app.models.identity import User
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import require_admin
from app.modules.identity.service import (
    clear_session_cookies,
    complete_password_reset,
    create_login_session,
    issue_password_reset,
    revoke_all_refresh_sessions,
    revoke_current_refresh_session,
    rotate_refresh_session,
    set_session_cookies,
)

router = APIRouter(prefix="/admin", tags=["administration-auth"])


class AdminLoginReq(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)


class AdminEmailReq(BaseModel):
    email: str = Field(min_length=3, max_length=320)


class AdminResetPasswordReq(BaseModel):
    token: str = Field(min_length=10)
    new_password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)

    @field_validator("new_password")
    @classmethod
    def _validate_new_password(cls, value: str) -> str:
        return validate_strong_password(value)

    @model_validator(mode="after")
    def _match(self) -> "AdminResetPasswordReq":
        if self.new_password != self.confirm_password:
            raise ValueError("new_password and confirm_password must match.")
        return self


class AdminProfilePatchReq(BaseModel):
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    phone: str | None = Field(default=None, min_length=5, max_length=32)


class AdminChangePasswordReq(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)

    @field_validator("new_password")
    @classmethod
    def _validate_new_password(cls, value: str) -> str:
        return validate_strong_password(value)

    @model_validator(mode="after")
    def _match(self) -> "AdminChangePasswordReq":
        if self.new_password != self.confirm_password:
            raise ValueError("new_password and confirm_password must match.")
        return self


@router.post("/auth/login", dependencies=[Depends(enforce_rate_limit("admin_login", 10))])
async def admin_login(
    body: AdminLoginReq,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    admin = (await db.execute(select(User).where(User.email == body.email.strip().lower()))).scalar_one_or_none()
    if admin is None or not admin.is_active or not verify_password(body.password, admin.password_hash):
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Invalid credentials.",
        )
    if admin.role != "ADMIN" or admin.admin_tier not in ("STANDARD_ADMIN", "FINANCE_ADMIN"):
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="FORBIDDEN_PORTAL",
            message="Customer accounts cannot authenticate on the Admin portal.",
        )
    access_token, expires_in, raw_refresh, csrf_token = await create_login_session(
        db, settings=settings, user=admin, audience="paysplit-admin"
    )
    await record_audit_log(
        db,
        actor_user_id=admin.id,
        actor_type="ADMIN",
        action="ADMIN_LOGIN",
        resource_type="user",
        resource_id=admin.id,
        ip_address=request.client.host if request.client else None,
        details={"admin_tier": admin.admin_tier},
    )
    await db.commit()
    set_session_cookies(
        response=response,
        settings=settings,
        portal_scope="ADMIN",
        raw_refresh_token=raw_refresh,
        csrf_token=csrf_token,
    )
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": expires_in,
        "csrf_token": csrf_token,
        "admin_tier": admin.admin_tier,
    }


@router.post("/auth/refresh")
async def admin_refresh(
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    admin, access_token, expires_in, new_raw, new_csrf = await rotate_refresh_session(
        db,
        request=request,
        settings=settings,
        portal_scope="ADMIN",
        required_role="ADMIN",
        audience="paysplit-admin",
    )
    set_session_cookies(
        response=response,
        settings=settings,
        portal_scope="ADMIN",
        raw_refresh_token=new_raw,
        csrf_token=new_csrf,
    )
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": expires_in,
        "csrf_token": new_csrf,
        "admin_tier": admin.admin_tier,
    }


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
async def admin_logout(
    request: Request,
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    await revoke_current_refresh_session(db, request=request, settings=settings, portal_scope="ADMIN")
    resp = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_session_cookies(resp, "ADMIN")
    return resp


@router.post("/auth/forgot-password", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(enforce_rate_limit("admin_forgot", 5))])
async def admin_forgot_password(
    body: AdminEmailReq,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    await issue_password_reset(
        db,
        email=body.email,
        portal_scope="ADMIN",
        required_role="ADMIN",
        settings=settings,
    )
    return {"status": "accepted"}


@router.post("/auth/reset-password")
async def admin_reset_password(
    body: AdminResetPasswordReq,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    await complete_password_reset(
        db,
        token=body.token,
        new_password=body.new_password,
        expected_portal_scope="ADMIN",
        ip_address=request.client.host if request.client else None,
    )
    return {"status": "password_reset"}


@router.patch("/settings/profile")
async def update_admin_profile(
    body: AdminProfilePatchReq,
    request: Request,
    admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    if body.first_name is not None:
        admin.first_name = body.first_name.strip()
    if body.last_name is not None:
        admin.last_name = body.last_name.strip()
    if body.phone is not None:
        admin.phone = body.phone.strip()
    admin.updated_at = datetime.now(timezone.utc)
    await record_audit_log(
        db,
        actor_user_id=admin.id,
        actor_type="ADMIN",
        action="ADMIN_PROFILE_UPDATED",
        resource_type="user",
        resource_id=admin.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return {
        "id": str(admin.id),
        "first_name": admin.first_name,
        "last_name": admin.last_name,
        "email": admin.email,
        "phone": admin.phone,
        "admin_tier": admin.admin_tier,
    }


@router.post("/settings/change-password")
async def change_admin_password(
    body: AdminChangePasswordReq,
    request: Request,
    admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    if not verify_password(body.current_password, admin.password_hash):
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="STEP_UP_REQUIRED",
            message="Current password is incorrect.",
        )
    admin.password_hash = hash_password(body.new_password)
    admin.updated_at = datetime.now(timezone.utc)
    await revoke_all_refresh_sessions(db, user_id=admin.id, reason="ADMIN_PASSWORD_CHANGED")
    await record_audit_log(
        db,
        actor_user_id=admin.id,
        actor_type="ADMIN",
        action="ADMIN_PASSWORD_CHANGED",
        resource_type="user",
        resource_id=admin.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return {"status": "password_changed"}
