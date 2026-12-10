"""PaySplit Salary Payments, Refunds, Adjustments, Returns, Splits & Ledger ORM models (#12–#20)."""

from __future__ import annotations

import uuid
from datetime import datetime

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
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.types import MAX_SINGLE_MONETARY_KOBO
from app.db.base import Base


class LedgerJournal(Base):
    __tablename__ = "ledger_journals"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    idempotency_key: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    event_type: Mapped[str] = mapped_column(String(48), nullable=False)
    reference_type: Mapped[str] = mapped_column(String(48), nullable=False)
    reference_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class LedgerEntry(Base):
    __tablename__ = "ledger_entries"
    __table_args__ = (
        CheckConstraint("direction IN ('DEBIT', 'CREDIT')", name="ledger_entries_direction_valid"),
        CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_SINGLE_MONETARY_KOBO}",
            name="ledger_entries_amount_bounds",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    journal_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("ledger_journals.id"), nullable=False)
    wallet_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("wallets.id"), nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    direction: Mapped[str] = mapped_column(String(16), nullable=False)
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    balance_after_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class SalaryPayment(Base):
    __tablename__ = "salary_payments"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_salary_payments_id_user"),
        UniqueConstraint("provider", "provider_reference", name="uq_salary_payments_provider_ref"),
        CheckConstraint(
            f"(gross_amount_kobo > 0 AND gross_amount_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            f"AND provider_fee_kobo >= 0 AND provider_fee_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            f"AND net_amount_kobo > 0 AND net_amount_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            "AND gross_amount_kobo = provider_fee_kobo + net_amount_kobo "
            "AND unallocated_available_kobo >= 0)",
            name="salary_payments_amount_bounds",
        ),
        CheckConstraint(
            "("
            "(classification = 'PENDING_CLASSIFICATION' AND status = 'HELD_UNCLASSIFIED') OR "
            "(classification = 'CONFIRMED_SALARY' AND status IN ('CONFIRMED', 'REFUNDED')) OR "
            "(classification = 'NON_SALARY_CREDIT' AND status IN ('NON_SALARY_CREDIT', 'REFUNDED'))"
            ")",
            name="salary_payments_classification_status_parity",
        ),
        ForeignKeyConstraint(
            ["virtual_account_id", "user_id"],
            ["virtual_accounts.id", "virtual_accounts.user_id"],
            name="fk_salary_payments_va_user",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    virtual_account_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_reference: Mapped[str] = mapped_column(String(128), nullable=False)
    gross_amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    provider_fee_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    net_amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    unallocated_available_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    classification: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    inflow_journal_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=True
    )
    classification_journal_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=True
    )
    is_admin_test_payin: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    initiated_by_admin_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), nullable=True
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class CollectionRefundEvent(Base):
    __tablename__ = "collection_refund_events"
    __table_args__ = (
        UniqueConstraint("id", "user_id", "salary_payment_id", name="uq_collection_refund_events_workflow"),
        CheckConstraint(
            f"(gross_refund_kobo > 0 AND gross_refund_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            f"AND recovered_from_user_kobo >= 0 AND recovered_from_user_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            f"AND shortfall_suspense_kobo >= 0 AND shortfall_suspense_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            "AND gross_refund_kobo = recovered_from_user_kobo + shortfall_suspense_kobo)",
            name="collection_refund_events_amount_bounds",
        ),
        CheckConstraint(
            "source_account_type IN ('NON_SALARY_HOLD', 'SALARY_CLEARING')",
            name="collection_refund_events_source_account_valid",
        ),
        ForeignKeyConstraint(
            ["salary_payment_id", "user_id"],
            ["salary_payments.id", "salary_payments.user_id"],
            name="fk_collection_refund_salary_user",
        ),
        Index(
            "uq_collection_refund_provider_ref",
            "provider",
            "provider_refund_reference",
            unique=True,
            postgresql_where=text("provider_refund_reference IS NOT NULL"),
        ),
        Index(
            "uq_collection_refund_webhook_event",
            "webhook_event_id",
            unique=True,
            postgresql_where=text("webhook_event_id IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    salary_payment_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_dispute_reference: Mapped[str | None] = mapped_column(String(128), nullable=True)
    provider_refund_reference: Mapped[str | None] = mapped_column(String(128), nullable=True)
    gross_refund_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    recovered_from_user_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    shortfall_suspense_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    source_account_type: Mapped[str] = mapped_column(String(24), nullable=False)
    journal_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=False
    )
    webhook_event_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("webhook_events.id"), nullable=True
    )
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class WalletSalaryReturn(Base):
    __tablename__ = "wallet_salary_returns"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_wallet_salary_returns_id_user"),
        CheckConstraint("source_account_scope = 'USER'", name="wallet_salary_returns_scope_user"),
        CheckConstraint("source_wallet_type = 'USER_SAVINGS'", name="wallet_salary_returns_type_savings"),
        CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_SINGLE_MONETARY_KOBO}",
            name="wallet_salary_returns_amount_bounds",
        ),
        CheckConstraint(
            "unallocated_available_kobo >= 0 AND unallocated_available_kobo <= amount_kobo",
            name="wallet_salary_returns_available_bounds",
        ),
        ForeignKeyConstraint(
            ["source_wallet_id", "user_id", "source_account_scope", "source_wallet_type"],
            ["wallets.id", "wallets.user_id", "wallets.account_scope", "wallets.wallet_type"],
            name="fk_wallet_salary_returns_user_savings",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    source_wallet_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    source_account_scope: Mapped[str] = mapped_column(String(16), nullable=False, server_default="USER")
    source_wallet_type: Mapped[str] = mapped_column(String(40), nullable=False, server_default="USER_SAVINGS")
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    unallocated_available_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    journal_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class SalaryFundingAdjustment(Base):
    __tablename__ = "salary_funding_adjustments"
    __table_args__ = (
        CheckConstraint(
            "funding_source_type IN ('SALARY_PAYMENT', 'WALLET_SALARY_RETURN')",
            name="salary_funding_adjustments_source_type_valid",
        ),
        CheckConstraint(
            "adjustment_type IN ('CHARGEBACK_OR_REFUND', 'WALLET_TO_SALARY_RETURN', 'CONFLICT_USER_RECOVERY')",
            name="salary_funding_adjustments_adj_type_valid",
        ),
        CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_SINGLE_MONETARY_KOBO}",
            name="salary_funding_adjustments_amount_bounds",
        ),
        CheckConstraint(
            "("
            "(funding_source_type = 'SALARY_PAYMENT' AND salary_payment_id IS NOT NULL AND wallet_salary_return_id IS NULL) "
            "OR "
            "(funding_source_type = 'WALLET_SALARY_RETURN' AND wallet_salary_return_id IS NOT NULL AND salary_payment_id IS NULL "
            "AND adjustment_type = 'CONFLICT_USER_RECOVERY')"
            ")",
            name="salary_funding_adjustments_exclusive_source",
        ),
        CheckConstraint(
            "("
            "(adjustment_type = 'WALLET_TO_SALARY_RETURN' AND source_wallet_id IS NOT NULL "
            "AND source_account_scope = 'USER' AND source_wallet_type = 'USER_SAVINGS' "
            "AND funding_source_type = 'SALARY_PAYMENT' AND reconciliation_conflict_id IS NULL) "
            "OR "
            "(adjustment_type = 'CHARGEBACK_OR_REFUND' AND source_wallet_id IS NULL "
            "AND source_account_scope IS NULL AND source_wallet_type IS NULL "
            "AND funding_source_type = 'SALARY_PAYMENT' AND reconciliation_conflict_id IS NULL) "
            "OR "
            "(adjustment_type = 'CONFLICT_USER_RECOVERY' AND source_wallet_id IS NULL "
            "AND source_account_scope IS NULL AND source_wallet_type IS NULL "
            "AND reconciliation_conflict_id IS NOT NULL)"
            ")",
            name="salary_funding_adjustments_exclusive_adj",
        ),
        ForeignKeyConstraint(
            ["salary_payment_id", "user_id"],
            ["salary_payments.id", "salary_payments.user_id"],
            name="fk_sfa_salary_user",
        ),
        ForeignKeyConstraint(
            ["wallet_salary_return_id", "user_id"],
            ["wallet_salary_returns.id", "wallet_salary_returns.user_id"],
            name="fk_sfa_return_user",
        ),
        ForeignKeyConstraint(
            ["source_wallet_id", "user_id", "source_account_scope", "source_wallet_type"],
            ["wallets.id", "wallets.user_id", "wallets.account_scope", "wallets.wallet_type"],
            name="fk_sfa_source_wallet_savings",
        ),
        ForeignKeyConstraint(
            ["reconciliation_conflict_id", "user_id"],
            ["reconciliation_conflicts.id", "reconciliation_conflicts.user_id"],
            name="fk_sfa_conflict_user",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    funding_source_type: Mapped[str] = mapped_column(String(32), nullable=False)
    salary_payment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    wallet_salary_return_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    adjustment_type: Mapped[str] = mapped_column(String(32), nullable=False)
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    journal_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ledger_journals.id"), unique=True, nullable=False
    )
    source_wallet_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    source_account_scope: Mapped[str | None] = mapped_column(String(16), nullable=True)
    source_wallet_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    reconciliation_conflict_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class SplitExecution(Base):
    __tablename__ = "split_executions"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_split_executions_id_user"),
        CheckConstraint("execution_mode IN ('AUTOMATIC', 'MANUAL')", name="split_executions_mode_valid"),
        CheckConstraint(
            "status IN ('PENDING', 'SUCCESSFUL', 'PARTIALLY_COMPLETED', 'FAILED')",
            name="split_executions_status_valid",
        ),
        CheckConstraint(
            "(total_available_before_kobo >= 0 AND total_allocated_kobo >= 0 AND unallocated_remainder_kobo >= 0 "
            "AND total_allocated_kobo <= total_available_before_kobo "
            "AND total_available_before_kobo = total_allocated_kobo + unallocated_remainder_kobo)",
            name="split_executions_totals_balance",
        ),
        ForeignKeyConstraint(
            ["salary_payment_id", "user_id"],
            ["salary_payments.id", "salary_payments.user_id"],
            name="fk_split_executions_salary_user",
        ),
        Index(
            "uq_split_executions_auto_per_salary",
            "salary_payment_id",
            unique=True,
            postgresql_where=text("execution_mode = 'AUTOMATIC'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    salary_payment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    execution_mode: Mapped[str] = mapped_column(String(16), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    total_available_before_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    total_allocated_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    unallocated_remainder_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    applied_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    skipped_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    failed_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    reversed_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    executed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class SplitExecutionFundingSource(Base):
    __tablename__ = "split_execution_funding_sources"
    __table_args__ = (
        UniqueConstraint(
            "id",
            "user_id",
            "split_execution_id",
            "funding_source_type",
            name="uq_split_exec_funding_src_workflow",
        ),
        CheckConstraint(
            "funding_source_type IN ('SALARY_PAYMENT', 'WALLET_SALARY_RETURN')",
            name="sefs_funding_source_type_valid",
        ),
        CheckConstraint(
            f"(amount_drawn_kobo > 0 AND amount_drawn_kobo <= {MAX_SINGLE_MONETARY_KOBO} "
            "AND restored_kobo >= 0 AND restored_kobo <= amount_drawn_kobo "
            f"AND source_principal_kobo_snapshot > 0 AND source_principal_kobo_snapshot <= {MAX_SINGLE_MONETARY_KOBO})",
            name="sefs_amount_bounds",
        ),
        CheckConstraint(
            "("
            "(funding_source_type = 'SALARY_PAYMENT' AND salary_payment_id IS NOT NULL AND wallet_salary_return_id IS NULL) "
            "OR "
            "(funding_source_type = 'WALLET_SALARY_RETURN' AND wallet_salary_return_id IS NOT NULL AND salary_payment_id IS NULL)"
            ")",
            name="sefs_exclusive_source",
        ),
        ForeignKeyConstraint(
            ["split_execution_id", "user_id"],
            ["split_executions.id", "split_executions.user_id"],
            name="fk_sefs_execution_user",
        ),
        ForeignKeyConstraint(
            ["salary_payment_id", "user_id"],
            ["salary_payments.id", "salary_payments.user_id"],
            name="fk_sefs_salary_user",
        ),
        ForeignKeyConstraint(
            ["wallet_salary_return_id", "user_id"],
            ["wallet_salary_returns.id", "wallet_salary_returns.user_id"],
            name="fk_sefs_return_user",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    split_execution_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    funding_source_type: Mapped[str] = mapped_column(String(32), nullable=False)
    salary_payment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    wallet_salary_return_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    amount_drawn_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    restored_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    source_principal_kobo_snapshot: Mapped[int] = mapped_column(BigInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class SplitExecutionItem(Base):
    __tablename__ = "split_execution_items"
    __table_args__ = (
        UniqueConstraint("id", "user_id", "split_execution_id", name="uq_sei_workflow"),
        UniqueConstraint(
            "id",
            "user_id",
            "split_execution_id",
            "target_beneficiary_id_snapshot",
            name="uq_sei_beneficiary_workflow",
        ),
        CheckConstraint(
            "target_type_snapshot IN ('WALLET', 'BENEFICIARY')",
            name="sei_target_type_valid",
        ),
        CheckConstraint(
            "allocation_type_snapshot IN ('FIXED_AMOUNT', 'PERCENTAGE')",
            name="sei_alloc_type_valid",
        ),
        CheckConstraint(
            "status IN ('APPLIED', 'SKIPPED_INSUFFICIENT_FUNDS', 'PENDING', 'FAILED', 'PARTIALLY_REVERSED', 'REVERSED')",
            name="sei_status_valid",
        ),
        CheckConstraint(
            f"((fixed_amount_kobo_snapshot IS NULL OR (fixed_amount_kobo_snapshot > 0 AND fixed_amount_kobo_snapshot <= {MAX_SINGLE_MONETARY_KOBO})) "
            "AND (percentage_bps_snapshot IS NULL OR (percentage_bps_snapshot >= 1 AND percentage_bps_snapshot <= 10000)) "
            f"AND computed_amount_kobo >= 0 AND computed_amount_kobo <= {MAX_SINGLE_MONETARY_KOBO})",
            name="sei_amount_bounds",
        ),
        CheckConstraint(
            "("
            "(target_type_snapshot = 'WALLET' AND target_wallet_id_snapshot IS NOT NULL AND target_beneficiary_id_snapshot IS NULL) "
            "OR "
            "(target_type_snapshot = 'BENEFICIARY' AND target_beneficiary_id_snapshot IS NOT NULL AND target_wallet_id_snapshot IS NULL)"
            ")",
            name="sei_exclusive_target",
        ),
        ForeignKeyConstraint(
            ["split_execution_id", "user_id"],
            ["split_executions.id", "split_executions.user_id"],
            name="fk_sei_execution_user",
        ),
        ForeignKeyConstraint(
            ["allocation_rule_id", "user_id", "target_type_snapshot"],
            ["allocation_rules.id", "allocation_rules.user_id", "allocation_rules.target_type"],
            name="fk_sei_rule_type",
        ),
        ForeignKeyConstraint(
            ["allocation_rule_id", "user_id", "target_wallet_id_snapshot"],
            ["allocation_rules.id", "allocation_rules.user_id", "allocation_rules.target_wallet_id"],
            name="fk_sei_rule_wallet",
        ),
        ForeignKeyConstraint(
            ["target_wallet_id_snapshot", "user_id"],
            ["wallets.id", "wallets.user_id"],
            name="fk_sei_wallet_user",
        ),
        ForeignKeyConstraint(
            ["allocation_rule_id", "user_id", "target_beneficiary_id_snapshot"],
            ["allocation_rules.id", "allocation_rules.user_id", "allocation_rules.target_beneficiary_id"],
            name="fk_sei_rule_beneficiary",
        ),
        ForeignKeyConstraint(
            ["target_beneficiary_id_snapshot", "user_id"],
            ["beneficiaries.id", "beneficiaries.user_id"],
            name="fk_sei_beneficiary_user",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    split_execution_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    allocation_rule_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    rule_name_snapshot: Mapped[str] = mapped_column(String(120), nullable=False)
    target_type_snapshot: Mapped[str] = mapped_column(String(24), nullable=False)
    target_wallet_id_snapshot: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    target_beneficiary_id_snapshot: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    destination_name_snapshot: Mapped[str] = mapped_column(String(120), nullable=False)
    destination_category_snapshot: Mapped[str | None] = mapped_column(String(64), nullable=True)
    destination_bank_name_snapshot: Mapped[str | None] = mapped_column(String(128), nullable=True)
    destination_account_masked_snapshot: Mapped[str | None] = mapped_column(String(32), nullable=True)
    rule_priority_snapshot: Mapped[int] = mapped_column(Integer, nullable=False)
    allocation_type_snapshot: Mapped[str] = mapped_column(String(24), nullable=False)
    fixed_amount_kobo_snapshot: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    percentage_bps_snapshot: Mapped[int | None] = mapped_column(Integer, nullable=True)
    computed_amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    skip_reason: Mapped[str | None] = mapped_column(String(128), nullable=True)
    failure_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
