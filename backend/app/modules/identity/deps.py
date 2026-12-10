"""Authentication, RBAC, email-verified, KYC-approved, and portal-isolation FastAPI dependencies."""

from __future__ import annotations

import uuid

import jwt
from fastapi import Depends, Header, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.security import decode_access_token
from app.db.session import get_app_settings, get_db_session
from app.models.identity import User


def _extract_bearer_token(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Missing or invalid Bearer access token.",
        )
    return authorization[7:].strip()


async def _load_authenticated_user(
    *,
    token: str,
    expected_audience: str,
    required_role: str,
    settings: Settings,
    db: AsyncSession,
) -> User:
    try:
        claims = decode_access_token(token=token, settings=settings, expected_audience=expected_audience)
    except jwt.ExpiredSignatureError as exc:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="TOKEN_EXPIRED",
            message="Access token has expired.",
        ) from exc
    except jwt.InvalidAudienceError as exc:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="FORBIDDEN_PORTAL",
            message="Token is not valid for this portal.",
        ) from exc
    except jwt.PyJWTError as exc:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Invalid access token.",
        ) from exc

    try:
        user_id = uuid.UUID(str(claims["sub"]))
    except (ValueError, KeyError) as exc:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Malformed subject claim.",
        ) from exc

    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None or not user.is_active:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Account is inactive or not found.",
        )
    if user.role != required_role:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="FORBIDDEN_PORTAL",
            message="Portal access denied for this account role.",
        )
    return user


async def get_current_user(
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> User:
    token = _extract_bearer_token(authorization)
    return await _load_authenticated_user(
        token=token,
        expected_audience="paysplit-web",
        required_role="USER",
        settings=settings,
        db=db,
    )


async def require_email_verified_user(current_user: User = Depends(get_current_user)) -> User:
    if not current_user.email_verified:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="EMAIL_NOT_VERIFIED",
            message="Verify your email address before accessing this resource.",
        )
    return current_user


async def require_eligible_user(current_user: User = Depends(require_email_verified_user)) -> User:
    if current_user.kyc_status != "APPROVED":
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="KYC_NOT_APPROVED",
            message="Complete identity verification before performing this financial action.",
        )
    return current_user


def require_admin(min_tier: str = "STANDARD_ADMIN"):
    async def _admin_dep(
        authorization: str | None = Header(default=None),
        settings: Settings = Depends(get_app_settings),
        db: AsyncSession = Depends(get_db_session),
    ) -> User:
        token = _extract_bearer_token(authorization)
        admin = await _load_authenticated_user(
            token=token,
            expected_audience="paysplit-admin",
            required_role="ADMIN",
            settings=settings,
            db=db,
        )
        # DB-fresh admin_tier check (never trusting stale JWT claims alone)
        if min_tier == "FINANCE_ADMIN" and admin.admin_tier != "FINANCE_ADMIN":
            raise ApiError(
                status_code=status.HTTP_403_FORBIDDEN,
                code="FORBIDDEN_ADMIN_TIER",
                message="FINANCE_ADMIN privileges required for this operation.",
            )
        if admin.admin_tier not in ("STANDARD_ADMIN", "FINANCE_ADMIN"):
            raise ApiError(
                status_code=status.HTTP_403_FORBIDDEN,
                code="FORBIDDEN_ADMIN_TIER",
                message="Valid admin tier required.",
            )
        return admin

    return _admin_dep
