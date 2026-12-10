"""PaySplit Payouts, Reversals, Webhooks, Conflicts, Notifications & Audit ORM models (#21–#28)."""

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
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.types import MAX_SINGLE_MONETARY_KOBO
from app.db.base import Base


class WebhookEvent(Base):
    __tablename__ = "webhook_events"
    __table_args__ = (
        UniqueConstraint("provider", "provider_event_key", name="uq_webhook_events_provider_key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_event_key: Mapped[str] = mapped_column(String(255), nullable=False)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    signature_valid: Mapped[bool] = mapped_column(Boolean, nullable=False)
    processing_status: Mapped[str] = mapped_column(String(32), nullable=False)
    payload_redacted_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class PayoutTransfer(Base):
    __tablename__ = "payout_transfers"
    __table_args__ = (
        UniqueConstraint(
            "id",
            "user_id",
            "split_execution_item_id",
            "split_execution_id",
            name="uq_payout_transfers_workflow",
        ),
        UniqueConstraint("id", "user_id", "split_execution_id", name="uq_payout_transfers_id_user_exec"),
        CheckConstraint(
            f"(amount_kobo > 0 AND amount_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            "AND total_reversed_kobo >= 0 AND total_reversed_kobo <= amount_kobo "
            f"AND fee_kobo >= 0 AND fee_kobo <= {MAX_SINGLE_MONETARY_KOBO})",
            name="payout_transfers_amount_bounds",
        ),
        CheckConstraint(
            "status IN ('INITIATED', 'OTP_REQUIRED', 'PENDING', 'UNCERTAIN', 'SUCCESS', "
            "'PARTIALLY_REVERSED', 'REVERSED', 'FAILED', 'RECONCILIATION_CONFLICT')",
            name="payout_transfers_status_valid",
        ),
        ForeignKeyConstraint(
            ["split_execution_item_id", "user_id", "split_execution_id", "beneficiary_id"],
            [
                "split_execution_items.id",
                "split_execution_items.user_id",
                "split_execution_items.split_execution_id",
                "split_execution_items.target_beneficiary_id_snapshot",
            ],
            name="fk_payout_transfers_item_workflow",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    split_execution_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    split_execution_item_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), unique=True, nullable=False)
    beneficiary_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    total_reversed_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    fee_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    idempotency_reference: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False, server_default="paystack")
    provider_transfer_code: Mapped[str | None] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    failure_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_reconciled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class PayoutReversalEvent(Base):
    __tablename__ = "payout_reversal_events"
    __table_args__ = (
        UniqueConstraint("id", "user_id", "split_execution_id", name="uq_payout_reversal_events_id_user_exec"),
        UniqueConstraint("id", "user_id", "payout_transfer_id", "split_execution_id", name="uq_pre_workflow"),
        CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_SINGLE_MONETARY_KOBO}",
            name="payout_reversal_events_amount_bounds",
        ),
        CheckConstraint(
            "reversal_type IN ('PRE_SETTLEMENT_FAILURE', 'POST_SETTLEMENT_REVERSAL', 'PARTIAL_REVERSAL')",
            name="payout_reversal_events_type_valid",
        ),
        CheckConstraint(
            "((reversal_type IN ('PRE_SETTLEMENT_FAILURE', 'POST_SETTLEMENT_REVERSAL') AND is_full_reversal = TRUE) OR "
            "(reversal_type = 'PARTIAL_REVERSAL' AND is_full_reversal = FALSE))",
            name="payout_reversal_events_is_full_parity",
        ),
        ForeignKeyConstraint(
            ["payout_transfer_id", "user_id", "split_execution_item_id", "split_execution_id"],
            [
                "payout_transfers.id",
                "payout_transfers.user_id",
                "payout_transfers.split_execution_item_id",
                "payout_transfers.split_execution_id",
            ],
            name="fk_pre_payout_workflow",
        ),
        Index(
            "uq_pre_single_full_reversal",
            "payout_transfer_id",
            unique=True,
            postgresql_where=text("is_full_reversal = TRUE"),
        ),
        Index(
            "uq_pre_provider_ref",
            "provider_reversal_reference",
            unique=True,
            postgresql_where=text("provider_reversal_reference IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    payout_transfer_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    split_execution_item_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    split_execution_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    reversal_type: Mapped[str] = mapped_column(String(32), nullable=False)
    journal_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=False
    )
    webhook_event_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("webhook_events.id"), nullable=True
    )
    provider_reversal_reference: Mapped[str | None] = mapped_column(String(128), nullable=True)
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    is_full_reversal: Mapped[bool] = mapped_column(Boolean, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class PayoutReversalFundingRestoration(Base):
    __tablename__ = "payout_reversal_funding_restorations"
    __table_args__ = (
        UniqueConstraint("payout_reversal_event_id", "split_execution_funding_source_id", name="uq_prfr_event_source"),
        CheckConstraint(
            f"restored_amount_kobo > 0 AND restored_amount_kobo <= {MAX_SINGLE_MONETARY_KOBO}",
            name="prfr_amount_bounds",
        ),
        CheckConstraint(
            "funding_source_type IN ('SALARY_PAYMENT', 'WALLET_SALARY_RETURN')",
            name="prfr_source_type_valid",
        ),
        CheckConstraint(
            "("
            "(funding_source_type = 'SALARY_PAYMENT' AND salary_payment_id IS NOT NULL AND wallet_salary_return_id IS NULL) "
            "OR "
            "(funding_source_type = 'WALLET_SALARY_RETURN' AND wallet_salary_return_id IS NOT NULL AND salary_payment_id IS NULL)"
            ")",
            name="prfr_exclusive_source",
        ),
        ForeignKeyConstraint(
            ["payout_reversal_event_id", "user_id", "split_execution_id"],
            ["payout_reversal_events.id", "payout_reversal_events.user_id", "payout_reversal_events.split_execution_id"],
            name="fk_prfr_reversal_event_workflow",
        ),
        ForeignKeyConstraint(
            ["split_execution_funding_source_id", "user_id", "split_execution_id", "funding_source_type"],
            [
                "split_execution_funding_sources.id",
                "split_execution_funding_sources.user_id",
                "split_execution_funding_sources.split_execution_id",
                "split_execution_funding_sources.funding_source_type",
            ],
            name="fk_prfr_funding_source_workflow",
        ),
        ForeignKeyConstraint(
            ["salary_payment_id", "user_id"],
            ["salary_payments.id", "salary_payments.user_id"],
            name="fk_prfr_salary_user",
        ),
        ForeignKeyConstraint(
            ["wallet_salary_return_id", "user_id"],
            ["wallet_salary_returns.id", "wallet_salary_returns.user_id"],
            name="fk_prfr_return_user",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    payout_reversal_event_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    split_execution_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    split_execution_funding_source_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    funding_source_type: Mapped[str] = mapped_column(String(32), nullable=False)
    salary_payment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    wallet_salary_return_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    restored_amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class ReconciliationConflict(Base):
    __tablename__ = "reconciliation_conflicts"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_reconciliation_conflicts_id_user"),
        CheckConstraint(
            "conflict_type IN ('PAYOUT_CONTRADICTION', 'SALARY_CHARGEBACK_SHORTFALL', 'NON_SALARY_CHARGEBACK_SHORTFALL')",
            name="rc_conflict_type_valid",
        ),
        CheckConstraint(
            "status IN ('OPEN', 'UNDER_INVESTIGATION', 'RESOLVED_PROVIDER_REFUND', 'RESOLVED_USER_RECOVERY', 'RESOLVED_PLATFORM_WRITEOFF')",
            name="rc_status_valid",
        ),
        CheckConstraint(
            f"discrepancy_amount_kobo > 0 AND discrepancy_amount_kobo <= {MAX_SINGLE_MONETARY_KOBO}",
            name="rc_amount_bounds",
        ),
        CheckConstraint(
            "("
            "(conflict_type = 'PAYOUT_CONTRADICTION' AND payout_transfer_id IS NOT NULL "
            "AND split_execution_id IS NOT NULL AND restoration_event_id IS NOT NULL "
            "AND salary_payment_id IS NULL AND collection_refund_event_id IS NULL) "
            "OR "
            "(conflict_type IN ('SALARY_CHARGEBACK_SHORTFALL', 'NON_SALARY_CHARGEBACK_SHORTFALL') "
            "AND salary_payment_id IS NOT NULL AND collection_refund_event_id IS NOT NULL "
            "AND payout_transfer_id IS NULL AND split_execution_id IS NULL AND restoration_event_id IS NULL)"
            ")",
            name="rc_typed_references",
        ),
        ForeignKeyConstraint(
            ["payout_transfer_id", "user_id", "split_execution_id"],
            ["payout_transfers.id", "payout_transfers.user_id", "payout_transfers.split_execution_id"],
            name="fk_rc_payout_workflow",
        ),
        ForeignKeyConstraint(
            ["restoration_event_id", "user_id", "payout_transfer_id", "split_execution_id"],
            [
                "payout_reversal_events.id",
                "payout_reversal_events.user_id",
                "payout_reversal_events.payout_transfer_id",
                "payout_reversal_events.split_execution_id",
            ],
            name="fk_rc_reversal_workflow",
        ),
        ForeignKeyConstraint(
            ["salary_payment_id", "user_id"],
            ["salary_payments.id", "salary_payments.user_id"],
            name="fk_rc_salary_user",
        ),
        ForeignKeyConstraint(
            ["collection_refund_event_id", "user_id", "salary_payment_id"],
            ["collection_refund_events.id", "collection_refund_events.user_id", "collection_refund_events.salary_payment_id"],
            name="fk_rc_refund_workflow",
        ),
        Index(
            "ix_rc_salary_dispute_lookup",
            "salary_payment_id",
            "provider_dispute_reference",
            postgresql_where=text("salary_payment_id IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    conflict_type: Mapped[str] = mapped_column(String(40), nullable=False)
    payout_transfer_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), unique=True, nullable=True)
    split_execution_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    restoration_event_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    salary_payment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    collection_refund_event_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), unique=True, nullable=True)
    provider_dispute_reference: Mapped[str | None] = mapped_column(String(128), nullable=True)
    suspense_journal_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=False
    )
    resolution_journal_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=True
    )
    contradictory_webhook_event_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("webhook_events.id"), nullable=True
    )
    provider_evidence_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    discrepancy_amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, server_default="OPEN")
    resolution_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    resolved_by_admin_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), nullable=True
    )
    detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class NotificationPreference(Base):
    __tablename__ = "notification_preferences"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False)
    email_salary_received: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    email_disbursement_receipt: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    email_failed_transfer_alert: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    email_monthly_split_summary: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    in_app_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    channel: Mapped[str] = mapped_column(String(24), nullable=False)
    event_type: Mapped[str] = mapped_column(String(48), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    is_mandatory: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    delivery_status: Mapped[str] = mapped_column(String(24), nullable=False)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    next_retry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    actor_type: Mapped[str] = mapped_column(String(24), nullable=False)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    resource_type: Mapped[str] = mapped_column(String(64), nullable=False)
    resource_id: Mapped[str] = mapped_column(String(128), nullable=False)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    details_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
