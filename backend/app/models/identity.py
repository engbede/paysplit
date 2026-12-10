"""PaySplit Identity, Compliance, Idempotency & Outbox ORM models (Entities #1–#7)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

KYC_STATUSES_SQL = (
    "('NOT_STARTED', 'IN_PROGRESS', 'PENDING_REVIEW', 'ACTION_REQUIRED', "
    "'APPROVED', 'REJECTED', 'RE_VERIFICATION_REQUIRED')"
)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('USER', 'ADMIN')", name="users_role_valid"),
        CheckConstraint(
            "((role = 'USER' AND admin_tier IS NULL) OR "
            "(role = 'ADMIN' AND admin_tier IN ('STANDARD_ADMIN', 'FINANCE_ADMIN')))",
            name="users_role_admin_tier_parity",
        ),
        CheckConstraint(f"kyc_status IN {KYC_STATUSES_SQL}", name="users_kyc_status_valid"),
        CheckConstraint(
            "expected_salary_day IS NULL OR (expected_salary_day >= 1 AND expected_salary_day <= 31)",
            name="users_expected_salary_day_range",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    first_name: Mapped[str] = mapped_column(String(100), nullable=False)
    last_name: Mapped[str] = mapped_column(String(100), nullable=False)
    country_code: Mapped[str] = mapped_column(String(2), nullable=False, server_default="NG")
    phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False, server_default="USER")
    admin_tier: Mapped[str | None] = mapped_column(String(32), nullable=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    kyc_status: Mapped[str] = mapped_column(String(32), nullable=False, server_default="NOT_STARTED")
    onboarding_step: Mapped[str] = mapped_column(String(64), nullable=False, server_default="EMAIL_VERIFICATION")
    expected_salary_day: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class EmailVerificationToken(Base):
    __tablename__ = "email_verification_tokens"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"
    __table_args__ = (
        CheckConstraint("portal_scope IN ('USER', 'ADMIN')", name="password_reset_tokens_portal_scope_valid"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    portal_scope: Mapped[str] = mapped_column(String(16), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class RefreshSession(Base):
    __tablename__ = "refresh_sessions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    family_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    replaced_by_session_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("refresh_sessions.id"), nullable=True
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_reason: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class KycVerification(Base):
    __tablename__ = "kyc_verifications"
    __table_args__ = (
        CheckConstraint(f"status IN {KYC_STATUSES_SQL}", name="kyc_verifications_status_valid"),
        CheckConstraint("hash_key_version >= 1", name="kyc_verifications_hash_key_version_pos"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    country_code: Mapped[str] = mapped_column(String(2), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    id_type: Mapped[str] = mapped_column(String(32), nullable=False)
    id_number_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    hash_key_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))
    id_number_masked: Mapped[str] = mapped_column(String(32), nullable=False)
    international_fields_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    liveness_required: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    liveness_passed: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    challenge_code_required: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_reference: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True)
    rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_records"
    __table_args__ = (
        CheckConstraint(
            "status IN ('IN_PROGRESS', 'COMPLETED', 'UNCERTAIN_PENDING_RECONCILIATION', 'FAILED_BEFORE_DISPATCH')",
            name="idempotency_records_status_valid",
        ),
        Index(
            "uq_idempotency_authenticated",
            "user_id",
            "scope",
            "idempotency_key",
            unique=True,
            postgresql_where=text("user_id IS NOT NULL"),
        ),
        Index(
            "uq_idempotency_anonymous",
            "scope",
            "idempotency_key",
            unique=True,
            postgresql_where=text("user_id IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    scope: Mapped[str] = mapped_column(String(64), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(255), nullable=False)
    request_fingerprint_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(40), nullable=False)
    linked_resource_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    response_status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    response_body_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class OutboxJob(Base):
    __tablename__ = "outbox_jobs"
    __table_args__ = (
        CheckConstraint(
            "job_type IN ('WEBHOOK_PROCESS', 'EMAIL_DISPATCH', 'PAYOUT_DISPATCH', 'RECONCILIATION_CHECK', 'MONTHLY_SUMMARY')",
            name="outbox_jobs_job_type_valid",
        ),
        CheckConstraint(
            "status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'DEAD_LETTER')",
            name="outbox_jobs_status_valid",
        ),
        CheckConstraint("claim_generation >= 0", name="outbox_jobs_claim_generation_nonneg"),
        CheckConstraint(
            "((status = 'PROCESSING' AND claim_generation >= 1 AND claim_fencing_token IS NOT NULL "
            "AND claimed_by_worker_id IS NOT NULL AND claimed_at IS NOT NULL AND lease_expires_at IS NOT NULL) OR "
            "(status != 'PROCESSING' AND claim_fencing_token IS NULL AND claimed_by_worker_id IS NULL "
            "AND claimed_at IS NULL AND lease_expires_at IS NULL))",
            name="outbox_jobs_processing_lease_parity",
        ),
        CheckConstraint(
            "attempt_count >= 0 AND max_attempts >= 1 AND attempt_count <= max_attempts",
            name="outbox_jobs_attempt_bounds",
        ),
        CheckConstraint(
            "((status = 'DEAD_LETTER' AND dead_lettered_at IS NOT NULL) OR "
            "(status != 'DEAD_LETTER' AND dead_lettered_at IS NULL))",
            name="outbox_jobs_dlq_timestamp_parity",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    job_type: Mapped[str] = mapped_column(String(32), nullable=False)
    aggregate_type: Mapped[str] = mapped_column(String(64), nullable=False)
    aggregate_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    external_idempotency_key: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, server_default="PENDING")
    claim_generation: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    claim_fencing_token: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    claimed_by_worker_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("5"))
    next_retry_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    dead_lettered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
