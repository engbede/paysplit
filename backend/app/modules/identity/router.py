"""Identity module routes (/api/v1/auth/*) supporting Email or Phone authentication."""

from __future__ import annotations

import logging
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import or_, select, update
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

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE_SYNTHETIC_DOMAIN = "@phone.paysplit.local"


def _normalize_phone_e164(raw: str) -> str:
    """Normalize Nigerian (080.../234...) or international (+...) phone numbers to E.164."""
    cleaned = re.sub(r"[\s\-().]", "", raw.strip())
    if cleaned.startswith("00"):
        cleaned = "+" + cleaned[2:]
    if cleaned.startswith("+"):
        digits = re.sub(r"\D", "", cleaned)
        if not (8 <= len(digits) <= 15):
            raise ValueError("Enter a valid phone number (e.g. 08012345678 or +2348012345678).")
        return f"+{digits}"
    digits = re.sub(r"\D", "", cleaned)
    if len(digits) == 11 and digits.startswith("0"):
        return f"+234{digits[1:]}"
    if len(digits) == 13 and digits.startswith("234"):
        return f"+{digits}"
    if 10 <= len(digits) <= 15:
        return f"+{digits}"
    raise ValueError("Enter a valid email address or phone number (e.g. 08012345678 or +2348012345678).")


def _parse_contact_identifier(raw: str) -> tuple[str, str]:
    """Return ('email', normalized_email) or ('phone', e164_phone)."""
    val = (raw or "").strip()
    if not val:
        raise ValueError("Email or phone number is required.")
    if "@" in val:
        email_clean = val.lower()
        if not _EMAIL_RE.match(email_clean):
            raise ValueError("Enter a valid email address.")
        return "email", email_clean
    return "phone", _normalize_phone_e164(val)


def _synthetic_email_for_phone(e164_phone: str) -> str:
    digits = re.sub(r"\D", "", e164_phone)
    return f"phone_{digits}{_PHONE_SYNTHETIC_DOMAIN}"


def _is_synthetic_phone_email(email_val: str | None) -> bool:
    return bool(email_val and email_val.endswith(_PHONE_SYNTHETIC_DOMAIN))


async def _find_user_by_identifier(
    db: AsyncSession,
    *,
    channel: str,
    normalized_value: str,
    for_update: bool = False,
) -> User | None:
    if channel == "email":
        stmt = select(User).where(User.email == normalized_value)
    else:
        synthetic = _synthetic_email_for_phone(normalized_value)
        stmt = select(User).where(or_(User.phone == normalized_value, User.email == synthetic))
    if for_update:
        stmt = stmt.with_for_update()
    return (await db.execute(stmt)).scalar_one_or_none()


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
        '<p style="margin:0 0 16px;font-size:14px;color:#4B5563;">Use the 6-digit code below to verify your account:</p>'
        f'<div style="display:inline-block;padding:12px 20px;border-radius:8px;background:#EBF6FE;color:#0F324A;letter-spacing: 6px; font-size: 28px; font-weight: 700;">{otp_code}</div>'
        '<p style="margin:16px 0 0;font-size:13px;color:#6B7280;">It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>'
        "</div>"
    )


async def _issue_verification_otp(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    channel: str,
    destination: str,
) -> str:
    """Invalidate prior unused OTPs for user_id, store a 10-minute hashed 6-digit OTP, and dispatch via Email or SMS log."""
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

    if channel == "email":
        await enqueue_outbox_job(
            db,
            job_type="EMAIL_DISPATCH",
            aggregate_type="email_verification_token",
            aggregate_id=evt.id,
            external_idempotency_key=f"verify_email:{evt.id}",
            payload={
                "user_id": str(user_id),
                "to_email": destination,
                "subject": "Your PaySplit verification code",
                "text_body": f"Your PaySplit verification code is {otp_code}. It expires in 10 minutes.",
                "html_body": _build_verification_otp_html(otp_code),
                "otp": otp_code,
            },
        )
    else:
        settings = get_app_settings()
        if (settings.sms_provider or "dojah").strip().lower() == "dojah":
            try:
                from app.providers.dojah_email import DojahClient

                sms_res = await DojahClient(settings).send_sms_otp(
                    destination_e164=destination,
                    otp_code=otp_code,
                    expiry_minutes=10,
                )
                logger.info(
                    "Dojah SMS OTP result for %s (user_id=%s, dispatched=%s, ref=%s)",
                    destination,
                    user_id,
                    sms_res.get("dispatched"),
                    sms_res.get("reference_id"),
                )
            except Exception as exc:
                logger.warning("Dojah SMS dispatch failed for %s: %s", destination, exc)
                if not settings.sandbox_mode:
                    raise
        logger.info("SMS verification OTP issued for %s (user_id=%s): %s", destination, user_id, otp_code)
    return otp_code


class RegisterReq(BaseModel):
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(min_length=1, max_length=100)
    email: str | None = Field(default=None, min_length=3, max_length=320)
    phone: str | None = Field(default=None, min_length=5, max_length=32)
    identifier: str | None = Field(default=None, min_length=3, max_length=320)
    password: str = Field(min_length=8, max_length=128)
    confirm_password: str = Field(min_length=8, max_length=128)

    @model_validator(mode="after")
    def _validate_all(self) -> "RegisterReq":
        raw_contact = self.identifier or self.email or self.phone or ""
        channel, normalized = _parse_contact_identifier(raw_contact)
        object.__setattr__(self, "_contact_channel", channel)
        object.__setattr__(self, "_contact_value", normalized)
        validate_strong_password(self.password)
        if self.password != self.confirm_password:
            raise ValueError("password and confirm_password must match.")
        return self


class VerifyEmailReq(BaseModel):
    email: str | None = Field(default=None, min_length=3, max_length=320)
    phone: str | None = Field(default=None, min_length=5, max_length=32)
    identifier: str | None = Field(default=None, min_length=3, max_length=320)
    otp: str = Field(pattern=r"^\d{6}$")

    @model_validator(mode="after")
    def _validate_contact(self) -> "VerifyEmailReq":
        raw_contact = self.identifier or self.email or self.phone or ""
        channel, normalized = _parse_contact_identifier(raw_contact)
        object.__setattr__(self, "_contact_channel", channel)
        object.__setattr__(self, "_contact_value", normalized)
        return self


class EmailOnlyReq(BaseModel):
    email: str | None = Field(default=None, min_length=3, max_length=320)
    phone: str | None = Field(default=None, min_length=5, max_length=32)
    identifier: str | None = Field(default=None, min_length=3, max_length=320)

    @model_validator(mode="after")
    def _validate_contact(self) -> "EmailOnlyReq":
        raw_contact = self.identifier or self.email or self.phone or ""
        channel, normalized = _parse_contact_identifier(raw_contact)
        object.__setattr__(self, "_contact_channel", channel)
        object.__setattr__(self, "_contact_value", normalized)
        return self


class LoginReq(BaseModel):
    email: str | None = Field(default=None, min_length=3, max_length=320)
    phone: str | None = Field(default=None, min_length=5, max_length=32)
    identifier: str | None = Field(default=None, min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def _validate_contact(self) -> "LoginReq":
        raw_contact = self.identifier or self.email or self.phone or ""
        channel, normalized = _parse_contact_identifier(raw_contact)
        object.__setattr__(self, "_contact_channel", channel)
        object.__setattr__(self, "_contact_value", normalized)
        return self


class ResetPasswordReq(BaseModel):
    token: str = Field(min_length=10)
    new_password: str = Field(min_length=8, max_length=128)
    confirm_password: str = Field(min_length=8, max_length=128)

    @model_validator(mode="after")
    def _match(self) -> "ResetPasswordReq":
        validate_strong_password(self.new_password)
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
    new_password: str = Field(min_length=8, max_length=128)
    confirm_password: str = Field(min_length=8, max_length=128)

    @model_validator(mode="after")
    def _match(self) -> "ChangePasswordReq":
        validate_strong_password(self.new_password)
        if self.new_password != self.confirm_password:
            raise ValueError("new_password and confirm_password must match.")
        return self


class CloseAccountReq(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)


def _serialize_me(user: User) -> dict[str, Any]:
    public_email = "" if _is_synthetic_phone_email(user.email) else user.email
    return {
        "id": str(user.id),
        "first_name": user.first_name,
        "last_name": user.last_name,
        "email": public_email,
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
    channel: str = getattr(body, "_contact_channel")
    contact_value: str = getattr(body, "_contact_value")

    if channel == "phone":
        existing_phone = (
            await db.execute(select(User.id).where(User.phone == contact_value))
        ).scalar_one_or_none()
        if existing_phone is not None:
            raise ApiError(
                status_code=status.HTTP_409_CONFLICT,
                code="DUPLICATE_RESOURCE",
                message="An account with this phone number already exists.",
            )
        db_email = _synthetic_email_for_phone(contact_value)
        db_phone = contact_value
    else:
        db_email = contact_value
        db_phone = _normalize_phone_e164(body.phone) if body.phone else None

    user = User(
        id=uuid.uuid4(),
        email=db_email,
        phone=db_phone,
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
            message=f"An account with this {channel} already exists.",
        ) from exc

    db.add(NotificationPreference(id=uuid.uuid4(), user_id=user.id))
    await provision_user_control_wallets(db, user.id)
    otp_code = await _issue_verification_otp(
        db,
        user_id=user.id,
        channel=channel,
        destination=contact_value,
    )
    await record_audit_log(
        db,
        actor_user_id=user.id,
        actor_type="USER",
        action="USER_REGISTERED",
        resource_type="user",
        resource_id=user.id,
        ip_address=request.client.host if request.client else None,
        details={"country_code": user.country_code, "auth_channel": channel},
    )
    await db.commit()
    if channel == "email":
        await _drain_outbox_safely(
            request=request,
            settings=settings,
            payment_provider=payment_provider,
            email_provider=email_provider,
            action_label="register",
        )

    payload: dict[str, Any] = {
        "user_id": str(user.id),
        "email_verified": False,
        "channel": channel,
        "identifier": contact_value,
    }
    if channel == "phone" and settings.sandbox_mode:
        payload["sandbox_otp"] = otp_code
    return payload


@router.post("/verify-email")
async def verify_email(
    body: VerifyEmailReq,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, bool]:
    channel: str = getattr(body, "_contact_channel")
    contact_value: str = getattr(body, "_contact_value")
    otp_clean = body.otp.strip()
    now = datetime.now(timezone.utc)
    user = await _find_user_by_identifier(
        db,
        channel=channel,
        normalized_value=contact_value,
        for_update=True,
    )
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
        details={"channel": channel},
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
) -> dict[str, Any]:
    channel: str = getattr(body, "_contact_channel")
    contact_value: str = getattr(body, "_contact_value")
    user = await _find_user_by_identifier(db, channel=channel, normalized_value=contact_value)
    sandbox_otp: str | None = None
    if user is not None and not user.email_verified and user.is_active and user.role == "USER":
        otp_code = await _issue_verification_otp(
            db,
            user_id=user.id,
            channel=channel,
            destination=contact_value,
        )
        await db.commit()
        if channel == "email":
            await _drain_outbox_safely(
                request=request,
                settings=settings,
                payment_provider=payment_provider,
                email_provider=email_provider,
                action_label="resend_verification",
            )
        elif settings.sandbox_mode:
            sandbox_otp = otp_code

    resp: dict[str, Any] = {"status": "accepted", "channel": channel}
    if sandbox_otp:
        resp["sandbox_otp"] = sandbox_otp
    return resp


@router.post("/login", dependencies=[Depends(enforce_rate_limit("auth_login", 10))])
async def login(
    body: LoginReq,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    channel: str = getattr(body, "_contact_channel")
    contact_value: str = getattr(body, "_contact_value")
    user = await _find_user_by_identifier(db, channel=channel, normalized_value=contact_value)
    if user is None or not user.is_active or not verify_password(body.password, user.password_hash):
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Invalid email/phone or password.",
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
        details={"channel": channel},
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
    channel: str = getattr(body, "_contact_channel")
    contact_value: str = getattr(body, "_contact_value")
    if channel == "email":
        await issue_password_reset(
            db,
            email=contact_value,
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
        current_user.phone = _normalize_phone_e164(body.phone)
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
