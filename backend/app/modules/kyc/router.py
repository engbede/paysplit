"""KYC verification module (/api/v1/kyc/*): NG BVN/NIN + GH/GB/US metadata + Dojah liveness."""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.pagination import iso_utc
from app.core.rate_limit import enforce_rate_limit
from app.core.security import hmac_kyc_identifier, mask_identity_number, mask_person_name
from app.db.session import get_app_settings, get_db_session
from app.models.identity import KycVerification, User
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import require_email_verified_user
from app.providers.base import KycProvider
from app.providers.deps import get_kyc_provider

router = APIRouter(prefix="/kyc", tags=["kyc"])


class KycSubmitReq(BaseModel):
    id_type: str = Field(pattern=r"^(BVN|NIN|PASSPORT|NATIONAL_ID)$")
    id_number: str = Field(min_length=5, max_length=64)
    country_code: str = Field(pattern=r"^(NG|GH|GB|US)$")
    consent_accepted: bool
    international_fields: dict[str, Any] | None = None

    @model_validator(mode="after")
    def _validate_kyc_rules(self) -> "KycSubmitReq":
        if not self.consent_accepted:
            raise ValueError("Explicit consent_accepted=true is required before KYC submission.")
        if self.country_code == "NG" and self.id_type not in ("BVN", "NIN"):
            raise ValueError("Nigeria KYC requires id_type 'BVN' or 'NIN'.")
        clean_id = self.id_number.strip()
        if self.country_code == "NG" and self.id_type in ("BVN", "NIN"):
            if not re.fullmatch(r"\d{11}", clean_id):
                raise ValueError("Nigerian BVN and NIN must be exactly 11 numeric digits.")
        self.id_number = clean_id
        if self.country_code != "NG" and self.id_type not in ("PASSPORT", "NATIONAL_ID"):
            raise ValueError("International profile (GH/GB/US) requires 'PASSPORT' or 'NATIONAL_ID'.")
        if self.international_fields:
            for k in self.international_fields:
                if any(b in k.lower() for b in ("image", "selfie", "photo", "blob", "document_bytes")):
                    raise ValueError("Raw binary images or selfies must not be stored in international_fields.")
        return self


class VerifyCodeReq(BaseModel):
    verification_id: uuid.UUID
    code: str = Field(min_length=1, max_length=16)


class LivenessReq(BaseModel):
    verification_id: uuid.UUID
    session_payload: dict[str, Any]


@router.get("/status")
async def get_kyc_status(
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    latest = (
        await db.execute(
            select(KycVerification)
            .where(KycVerification.user_id == current_user.id)
            .order_by(KycVerification.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return {
        "kyc_status": current_user.kyc_status,
        "onboarding_step": current_user.onboarding_step,
        "liveness_required": latest.liveness_required if latest else True,
        "challenge_code_required": latest.challenge_code_required if latest else False,
        "next_step": "COMPLETE_LIVENESS"
        if (latest and latest.liveness_required and not latest.liveness_passed)
        else ("NONE" if current_user.kyc_status == "APPROVED" else "SUBMIT_IDENTITY"),
        "eligible_for_financial_actions": current_user.kyc_status == "APPROVED",
    }


def _name_tokens(value: str | None) -> set[str]:
    if not value:
        return set()
    return {tok for tok in re.split(r"[\s-]+", str(value).strip().lower()) if tok}


@router.post("/submit", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(enforce_rate_limit("kyc_submit", 5))])
async def submit_kyc(
    body: KycSubmitReq,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    kyc_provider: KycProvider = Depends(get_kyc_provider),
) -> dict[str, Any]:
    if current_user.kyc_status == "APPROVED":
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="KYC_ALREADY_APPROVED",
            message="Your account identity is already verified.",
        )

    id_hash = hmac_kyc_identifier(
        settings=settings,
        country_code=body.country_code,
        id_type=body.id_type,
        id_number=body.id_number,
    )
    duplicate_row = (
        await db.execute(
            select(KycVerification.id)
            .where(
                KycVerification.id_number_hash == id_hash,
                KycVerification.user_id != current_user.id,
                KycVerification.status.in_(["APPROVED", "IN_PROGRESS"]),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if duplicate_row is not None:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="DUPLICATE_IDENTITY",
            message="This identity number is already associated with another PaySplit account.",
        )

    # Provider call executes outside DB locks
    try:
        provider_res = await kyc_provider.submit_identity(
            country_code=body.country_code,
            id_type=body.id_type,
            id_number=body.id_number,
            first_name=current_user.first_name,
            last_name=current_user.last_name,
            international_fields=body.international_fields,
        )
    except ValueError as exc:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code="IDENTITY_NOT_FOUND",
            message=str(exc),
        ) from exc
    except Exception as exc:
        raise ApiError(
            status_code=status.HTTP_502_BAD_GATEWAY,
            code="PROVIDER_UNAVAILABLE",
            message=f"KYC provider request failed: {exc}",
        ) from exc

    verified_first = provider_res.get("verified_first_name")
    verified_last = provider_res.get("verified_last_name")
    if body.country_code == "NG" and body.id_type in ("BVN", "NIN"):
        if not (
            isinstance(verified_first, str)
            and verified_first.strip()
            and isinstance(verified_last, str)
            and verified_last.strip()
        ):
            raise ApiError(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                code="IDENTITY_UNVERIFIED",
                message="Legal name could not be verified from the BVN/NIN registry.",
            )
    if not settings.sandbox_mode and (verified_first or verified_last):
        provider_tokens = _name_tokens(verified_first) | _name_tokens(verified_last)
        user_first_tokens = _name_tokens(current_user.first_name)
        user_last_tokens = _name_tokens(current_user.last_name)
        first_matches = bool(user_first_tokens and (user_first_tokens & provider_tokens))
        last_matches = bool(user_last_tokens and (user_last_tokens & provider_tokens))
        if not (first_matches and last_matches):
            raise ApiError(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                code="IDENTITY_NAME_MISMATCH",
                message="The legal name on this NIN/BVN does not match your registered PaySplit account name.",
            )

    verification_id = uuid.uuid4()
    active_kyc_provider = (settings.kyc_provider or "dojah").strip().lower()
    stored_provider = (
        "facia"
        if active_kyc_provider == "facia"
        else (active_kyc_provider if body.country_code == "NG" else "paysplit-intl-meta")
    )
    kyc_row = KycVerification(
        id=verification_id,
        user_id=current_user.id,
        country_code=body.country_code,
        provider=stored_provider,
        id_type=body.id_type,
        id_number_hash=id_hash,
        hash_key_version=settings.kyc_hash_key_version,
        id_number_masked=mask_identity_number(body.id_number),
        international_fields_json=body.international_fields,
        liveness_required=bool(provider_res.get("liveness_required", True)),
        liveness_passed=False,
        challenge_code_required=bool(provider_res.get("challenge_code_required", False)),
        status=str(provider_res.get("status", "IN_PROGRESS")),
        provider_reference=provider_res.get("provider_reference"),
    )
    db.add(kyc_row)
    current_user.country_code = body.country_code
    current_user.kyc_status = kyc_row.status
    current_user.onboarding_step = "KYC_LIVENESS"
    current_user.updated_at = datetime.now(timezone.utc)

    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="KYC_SUBMITTED",
        resource_type="kyc_verification",
        resource_id=verification_id,
        ip_address=request.client.host if request.client else None,
        details={
            "country_code": body.country_code,
            "id_type": body.id_type,
            "consent_accepted": True,
        },
    )
    await db.commit()
    return {
        "verification_id": str(verification_id),
        "status": kyc_row.status,
        "challenge_code_required": kyc_row.challenge_code_required,
        "liveness_required": kyc_row.liveness_required,
        "verified_name_masked": mask_person_name(current_user.first_name, current_user.last_name),
    }


@router.post("/verify-code")
async def verify_kyc_code(
    body: VerifyCodeReq,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
    kyc_provider: KycProvider = Depends(get_kyc_provider),
) -> dict[str, Any]:
    kyc_row = (
        await db.execute(
            select(KycVerification).where(
                KycVerification.id == body.verification_id,
                KycVerification.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if kyc_row is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="KYC verification not found.")
    res = await kyc_provider.verify_challenge_code(
        provider_reference=kyc_row.provider_reference or str(kyc_row.id),
        code=body.code,
    )
    if not res.get("verified"):
        raise ApiError(status_code=400, code="VALIDATION_ERROR", message="Invalid verification code.")
    kyc_row.challenge_code_required = False
    await db.commit()
    return {"verification_id": str(kyc_row.id), "verified": True}


@router.post("/liveness")
async def verify_kyc_liveness(
    body: LivenessReq,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
    kyc_provider: KycProvider = Depends(get_kyc_provider),
) -> dict[str, Any]:
    kyc_row = (
        await db.execute(
            select(KycVerification).where(
                KycVerification.id == body.verification_id,
                KycVerification.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if kyc_row is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="KYC verification not found.")

    try:
        res = await kyc_provider.verify_liveness(
            provider_reference=kyc_row.provider_reference or str(kyc_row.id),
            session_payload=body.session_payload,
        )
    except Exception as exc:
        raise ApiError(status_code=502, code="PROVIDER_UNAVAILABLE", message=f"Liveness provider error: {exc}") from exc

    now = datetime.now(timezone.utc)
    passed = bool(res.get("liveness_passed", False))
    kyc_row.liveness_passed = passed
    kyc_row.status = str(res.get("status") or ("APPROVED" if passed else "ACTION_REQUIRED"))
    if kyc_row.status == "APPROVED":
        kyc_row.verified_at = now
        current_user.onboarding_step = "VIRTUAL_ACCOUNT"
    current_user.kyc_status = kyc_row.status
    current_user.updated_at = now

    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="KYC_LIVENESS_RESULT",
        resource_type="kyc_verification",
        resource_id=kyc_row.id,
        ip_address=request.client.host if request.client else None,
        details={"status": kyc_row.status, "liveness_passed": passed},
    )
    await db.commit()
    return {
        "verification_id": str(kyc_row.id),
        "liveness_passed": kyc_row.liveness_passed,
        "kyc_status": kyc_row.status,
    }


@router.get("/history")
async def get_kyc_history(
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    rows = (
        await db.execute(
            select(KycVerification)
            .where(KycVerification.user_id == current_user.id)
            .order_by(KycVerification.created_at.desc())
        )
    ).scalars().all()
    return {
        "items": [
            {
                "id": str(r.id),
                "id_type": r.id_type,
                "id_number_masked": r.id_number_masked,
                "status": r.status,
                "liveness_passed": r.liveness_passed,
                "rejection_reason": r.rejection_reason,
                "created_at": iso_utc(r.created_at),
            }
            for r in rows
        ]
    }
