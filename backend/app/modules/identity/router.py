"""Identity module routes (/api/v1/auth/*)."""

from __future__ import annotations

import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.rate_limit import enforce_rate_limit
from app.core.security import (
    hash_opaque_token,
    hash_password,
    validate_strong_password,
    verify_password,
)
from app.db.session import get_app_settings, get_db_session, get_session_factory
from app.models.identity import EmailVerificationToken, User
from app.models.payouts_ops import NotificationPreference
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import get_current_user, require_email_verified_user
from app.modules.identity.service import (
    clear_session_cookies,
    close_customer_account,
    complete_password_reset,
    create_login_session,
    issue_password_reset,
    provision_user_control_wallets,
    revoke_all_refresh_sessions,
    revoke_current_refresh_session,
    rotate_refresh_session,
    set_session_cookies,
)
from app.modules.notifications.service import enqueue_outbox_job
from app.modules.payouts.worker import drain_outbox_jobs
from app.providers.base import EmailProvider, PaymentProvider
from app.providers.deps import get_email_provider, get_payment_provider

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["identity"])


async def _drain_outbox_safely(
    *,
    request: Request,
    settings: Settings,
    payment_provider: PaymentProvider,
    email_provider: EmailProvider,
    action_label: str,
) -> None:
    """Drain queued outbox jobs immediately after commit without failing the caller on transient errors."""
    try:
        custom_factory = getattr(request.app.state, "session_factory", None) or get_session_factory(settings)
        async with custom_factory() as drain_db:
            await drain_outbox_jobs(
                drain_db,
                settings=settings,
                payment_provider=payment_provider,
                email_provider=email_provider,
            )
    except Exception:
        logger.exception("Immediate outbox drain failed after %s; durable outbox job remains queued", action_label)


def _build_verification_otp_html(otp_code: str) -> str:
    """Render branded HTML email snippet displaying the 6-digit OTP code."""
    return (
        '<div style="font-family:Inter,Arial,sans-serif;color:#111827;padding:24px;">'
        '<h2 style="margin:0 0 12px;font-size:20px;color:#0F324A;">Your PaySplit verification code</h2>'
        '<p style="margin:0 0 16px;font-size:14px;color:#4B5563;">Use the 6-digit code below to verify your email address:</p>'
        f'<div style="display:inline-block;padding:12px 20px;border-radius:8px;background:#EBF6FE;color:#0F324A;letter-spacing: 6px; font-size: 28px; font-weight: 700;">{otp_code}</div>'
        '<p style="margin:16px 0 0;font-size:13px;color:#6B7280;">It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>'
        "</div>"
    )


async def _issue_email_verification_otp(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    to_email: str,
) -> str:
    """Invalidate prior unused OTPs for user_id, store a 10-minute hashed 6-digit OTP, and enqueue Brevo email."""
    now = datetime.now(timezone.utc)
    await db.execute(
        update(EmailVerificationToken)
        .where(
            EmailVerificationToken.user_id == user_id,
            EmailVerificationToken.used_at.is_(None),
        )
        .values(used_at=now)
    )
    otp_code = f"{secrets.randbelow(1_000_000):06d}"
    evt = EmailVerificationToken(
        id=uuid.uuid4(),
        user_id=user_id,
        token_hash=hash_opaque_token(f"{user_id}:{otp_code}"),
        expires_at=now + timedelta(minutes=10),
    )
    db.add(evt)
    await enqueue_outbox_job(
        db,
        job_type="EMAIL_DISPATCH",
        aggregate_type="email_verification_token",
        aggregate_id=evt.id,
        external_idempotency_key=f"verify_email:{evt.id}",
        payload={
            "user_id": str(user_id),
            "to_email": to_email,
            "subject": "Your PaySplit verification code",
            "text_body": f"Your PaySplit email verification code is {otp_code}. It expires in 10 minutes.",
            "html_body": _build_verification_otp_html(otp_code),
            "otp": otp_code,
        },
    )
    return otp_code


class RegisterReq(BaseModel):
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)

    @field_validator("password")
    @classmethod
    def _validate_password(cls, value: str) -> str:
        return validate_strong_password(value)

    @model_validator(mode="after")
    def _passwords_match(self) -> "RegisterReq":
        if self.password != self.confirm_password:
            raise ValueError("password and confirm_password must match.")
        return self


class VerifyEmailReq(BaseModel):
    email: str = Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    otp: str = Field(pattern=r"^\d{6}$")


class EmailOnlyReq(BaseModel):
    email: str = Field(min_length=3, max_length=320)


class LoginReq(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)


class ResetPasswordReq(BaseModel):
    token: str = Field(min_length=10)
    new_password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)

    @field_validator("new_password")
    @classmethod
    def _validate_new_password(cls, value: str) -> str:
        return validate_strong_password(value)

    @model_validator(mode="after")
    def _match(self) -> "ResetPasswordReq":
        if self.new_password != self.confirm_password:
            raise ValueError("new_password and confirm_password must match.")
        return self


class ProfilePatchReq(BaseModel):
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    country_code: str | None = Field(default=None, pattern=r"^(NG|GH|GB|US)$")
    phone: str | None = Field(default=None, min_length=5, max_length=32)


class ChangePasswordReq(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)

    @field_validator("new_password")
    @classmethod
    def _validate_new_password(cls, value: str) -> str:
        return validate_strong_password(value)

    @model_validator(mode="after")
    def _match(self) -> "ChangePasswordReq":
        if self.new_password != self.confirm_password:
            raise ValueError("new_password and confirm_password must match.")
        return self


class CloseAccountReq(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)


def _serialize_me(user: User) -> dict[str, Any]:
    return {
        "id": str(user.id),
        "first_name": user.first_name,
        "last_name": user.last_name,
        "email": user.email,
        "country_code": user.country_code,
        "phone": user.phone,
        "email_verified": user.email_verified,
        "kyc_status": user.kyc_status,
        "onboarding_step": user.onboarding_step,
        "expected_salary_day": user.expected_salary_day,
    }


@router.post("/register", status_code=status.HTTP_201_CREATED, dependencies=[Depends(enforce_rate_limit("auth_register", 10))])
async def register(
    body: RegisterReq,
    request: Request,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
    email_provider: EmailProvider = Depends(get_email_provider),
) -> dict[str, Any]:
    email_clean = body.email.strip().lower()
    user = User(
        id=uuid.uuid4(),
        email=email_clean,
        password_hash=hash_password(body.password),
        first_name=body.first_name.strip(),
        last_name=body.last_name.strip(),
        role="USER",
        email_verified=False,
        kyc_status="NOT_STARTED",
        onboarding_step="EMAIL_VERIFICATION",
    )
    db.add(user)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="DUPLICATE_RESOURCE",
            message="An account with this email already exists.",
        ) from exc

    db.add(NotificationPreference(id=uuid.uuid4(), user_id=user.id))
    await provision_user_control_wallets(db, user.id)
    await _issue_email_verification_otp(db, user_id=user.id, to_email=email_clean)
    await record_audit_log(
        db,
        actor_user_id=user.id,
        actor_type="USER",
        action="USER_REGISTERED",
        resource_type="user",
        resource_id=user.id,
        ip_address=request.client.host if request.client else None,
        details={"country_code": user.country_code},
    )
    await db.commit()
    await _drain_outbox_safely(
        request=request,
        settings=settings,
        payment_provider=payment_provider,
        email_provider=email_provider,
        action_label="register",
    )

    return {"user_id": str(user.id), "email_verified": False}


@router.post("/verify-email")
async def verify_email(
    body: VerifyEmailReq,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, bool]:
    email_clean = str(body.email).strip().lower()
    otp_clean = body.otp.strip()
    now = datetime.now(timezone.utc)
    user = (
        await db.execute(select(User).where(User.email == email_clean).with_for_update())
    ).scalar_one_or_none()
    evt = None
    if user is not None:
        evt = (
            await db.execute(
                select(EmailVerificationToken)
                .where(
                    EmailVerificationToken.user_id == user.id,
                    EmailVerificationToken.token_hash == hash_opaque_token(f"{user.id}:{otp_clean}"),
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
    if user is None or evt is None or evt.used_at is not None or evt.expires_at <= now:
        raise ApiError(
            status_code=status.HTTP_400_BAD_REQUEST,
            code="VALIDATION_ERROR",
            message="Invalid or expired 6-digit verification code.",
        )
    user.email_verified = True
    if user.onboarding_step == "EMAIL_VERIFICATION":
        user.onboarding_step = "PROFILE_AND_KYC"
    user.updated_at = now
    evt.used_at = now
    await record_audit_log(
        db,
        actor_user_id=user.id,
        actor_type="USER",
        action="EMAIL_VERIFIED",
        resource_type="user",
        resource_id=user.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return {"email_verified": True}


@router.post("/resend-verification", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(enforce_rate_limit("auth_resend", 5))])
async def resend_verification(
    body: EmailOnlyReq,
    request: Request,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
    email_provider: EmailProvider = Depends(get_email_provider),
) -> dict[str, str]:
    user = (await db.execute(select(User).where(User.email == body.email.strip().lower()))).scalar_one_or_none()
    if user is not None and not user.email_verified and user.is_active and user.role == "USER":
        await _issue_email_verification_otp(db, user_id=user.id, to_email=user.email)
        await db.commit()
        await _drain_outbox_safely(
            request=request,
            settings=settings,
            payment_provider=payment_provider,
            email_provider=email_provider,
            action_label="resend_verification",
        )
    return {"status": "accepted"}


@router.post("/login", dependencies=[Depends(enforce_rate_limit("auth_login", 10))])
async def login(
    body: LoginReq,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    user = (await db.execute(select(User).where(User.email == body.email.strip().lower()))).scalar_one_or_none()
    if user is None or not user.is_active or not verify_password(body.password, user.password_hash):
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Invalid email or password.",
        )
    if user.role != "USER":
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="FORBIDDEN_PORTAL",
            message="Administrators must authenticate via the Admin portal.",
        )
    access_token, expires_in, raw_refresh, csrf_token = await create_login_session(
        db, settings=settings, user=user, audience="paysplit-web"
    )
    await record_audit_log(
        db,
        actor_user_id=user.id,
        actor_type="USER",
        action="USER_LOGIN",
        resource_type="user",
        resource_id=user.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    set_session_cookies(
        response=response,
        settings=settings,
        portal_scope="USER",
        raw_refresh_token=raw_refresh,
        csrf_token=csrf_token,
    )
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": expires_in,
        "csrf_token": csrf_token,
    }


@router.post("/refresh")
async def refresh(
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    _user, access_token, expires_in, new_raw, new_csrf = await rotate_refresh_session(
        db,
        request=request,
        settings=settings,
        portal_scope="USER",
        required_role="USER",
        audience="paysplit-web",
    )
    set_session_cookies(
        response=response,
        settings=settings,
        portal_scope="USER",
        raw_refresh_token=new_raw,
        csrf_token=new_csrf,
    )
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": expires_in,
        "csrf_token": new_csrf,
    }


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    _current_user: User = Depends(get_current_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    await revoke_current_refresh_session(db, request=request, settings=settings, portal_scope="USER")
    resp = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_session_cookies(resp, "USER")
    return resp


@router.post("/forgot-password", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(enforce_rate_limit("auth_forgot", 5))])
async def forgot_password(
    body: EmailOnlyReq,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    await issue_password_reset(
        db,
        email=body.email,
        portal_scope="USER",
        required_role="USER",
        settings=settings,
    )
    return {"status": "accepted"}


@router.post("/reset-password")
async def reset_password(
    body: ResetPasswordReq,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    await complete_password_reset(
        db,
        token=body.token,
        new_password=body.new_password,
        expected_portal_scope="USER",
        ip_address=request.client.host if request.client else None,
    )
    return {"status": "password_reset"}


@router.get("/me")
async def get_me(current_user: User = Depends(get_current_user)) -> dict[str, Any]:
    return _serialize_me(current_user)


@router.patch("/profile")
async def patch_profile(
    body: ProfilePatchReq,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    if body.first_name is not None:
        current_user.first_name = body.first_name.strip()
    if body.last_name is not None:
        current_user.last_name = body.last_name.strip()
    if body.country_code is not None:
        current_user.country_code = body.country_code.upper()
    if body.phone is not None:
        current_user.phone = body.phone.strip()
    current_user.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return _serialize_me(current_user)


@router.post("/change-password")
async def change_password(
    body: ChangePasswordReq,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    if not verify_password(body.current_password, current_user.password_hash):
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="STEP_UP_REQUIRED",
            message="Current password is incorrect.",
        )
    current_user.password_hash = hash_password(body.new_password)
    current_user.updated_at = datetime.now(timezone.utc)
    await revoke_all_refresh_sessions(db, user_id=current_user.id, reason="PASSWORD_CHANGED")
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="PASSWORD_CHANGED",
        resource_type="user",
        resource_id=current_user.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return {"status": "password_changed"}


@router.post("/close-account", status_code=status.HTTP_204_NO_CONTENT)
async def close_account(
    body: CloseAccountReq,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    await close_customer_account(
        db,
        user=current_user,
        current_password=body.current_password,
        ip_address=request.client.host if request.client else None,
    )
    resp = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_session_cookies(resp, "USER")
    return resp
