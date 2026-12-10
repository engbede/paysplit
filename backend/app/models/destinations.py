"""PaySplit Virtual Accounts, Wallets, Beneficiaries & Allocation Rules ORM models (#8–#11)."""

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


class VirtualAccount(Base):
    __tablename__ = "virtual_accounts"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_virtual_accounts_id_user"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_customer_code: Mapped[str] = mapped_column(String(128), nullable=False)
    provider_account_id: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    account_number: Mapped[str] = mapped_column(String(32), nullable=False)
    bank_name: Mapped[str] = mapped_column(String(128), nullable=False)
    bank_slug: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class Wallet(Base):
    __tablename__ = "wallets"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_wallets_id_user"),
        UniqueConstraint("id", "user_id", "account_scope", "wallet_type", name="uq_wallets_id_user_scope_type"),
        CheckConstraint(
            "("
            "(account_scope = 'USER' AND user_id IS NOT NULL AND balance_kobo >= 0 "
            "AND wallet_type IN ('SALARY_CLEARING', 'USER_SAVINGS', 'PAYOUT_IN_TRANSIT', 'NON_SALARY_HOLD')) "
            "OR "
            "(account_scope = 'SYSTEM' AND user_id IS NULL "
            "AND wallet_type IN ('COLLECTION_CLEARING', 'EXTERNAL_SETTLEMENT_CONTROL', "
            "'PROVIDER_FEE_WITHHELD', 'PROVIDER_FEE_EXPENSE', 'PAYSPLIT_FEE_REVENUE', "
            "'RECONCILIATION_SUSPENSE', 'PROVIDER_RECEIVABLE', 'PLATFORM_LOSS_WRITEOFF'))"
            ")",
            name="wallets_chart_of_accounts_scope",
        ),
        CheckConstraint(
            f"target_amount_kobo IS NULL OR (target_amount_kobo > 0 AND target_amount_kobo <= {MAX_SINGLE_MONETARY_KOBO})",
            name="wallets_target_amount_bounds",
        ),
        Index(
            "uq_wallets_system_type",
            "wallet_type",
            unique=True,
            postgresql_where=text("account_scope = 'SYSTEM'"),
        ),
        Index(
            "uq_wallets_user_control_types",
            "user_id",
            "wallet_type",
            unique=True,
            postgresql_where=text(
                "wallet_type IN ('SALARY_CLEARING', 'PAYOUT_IN_TRANSIT', 'NON_SALARY_HOLD') AND deleted_at IS NULL"
            ),
        ),
        Index(
            "uq_wallets_user_savings_name",
            "user_id",
            text("LOWER(name)"),
            unique=True,
            postgresql_where=text("wallet_type = 'USER_SAVINGS' AND deleted_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    account_scope: Mapped[str] = mapped_column(String(16), nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    wallet_type: Mapped[str] = mapped_column(String(40), nullable=False)
    category: Mapped[str | None] = mapped_column(String(64), nullable=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    target_amount_kobo: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, server_default="NGN")
    balance_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class Beneficiary(Base):
    __tablename__ = "beneficiaries"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_beneficiaries_id_user"),
        CheckConstraint("enc_key_version >= 1 AND hash_key_version >= 1", name="beneficiaries_key_versions_pos"),
        Index(
            "uq_beneficiaries_user_bank_hash",
            "user_id",
            "bank_code",
            "account_number_hash",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    category: Mapped[str | None] = mapped_column(String(64), nullable=True)
    bank_code: Mapped[str] = mapped_column(String(32), nullable=False)
    bank_name: Mapped[str] = mapped_column(String(128), nullable=False)
    account_number_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    enc_key_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))
    account_number_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    hash_key_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))
    account_number_masked: Mapped[str] = mapped_column(String(32), nullable=False)
    account_name: Mapped[str] = mapped_column(String(160), nullable=False)
    default_narration: Mapped[str | None] = mapped_column(String(200), nullable=True)
    provider: Mapped[str] = mapped_column(String(32), nullable=False, server_default="paystack")
    provider_recipient_code: Mapped[str | None] = mapped_column(String(128), nullable=True)
    recipient_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))


class AllocationRule(Base):
    __tablename__ = "allocation_rules"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_allocation_rules_id_user"),
        UniqueConstraint("id", "user_id", "target_type", name="uq_allocation_rules_id_user_type"),
        UniqueConstraint("id", "user_id", "target_wallet_id", name="uq_allocation_rules_id_user_wallet"),
        UniqueConstraint("id", "user_id", "target_beneficiary_id", name="uq_allocation_rules_id_user_beneficiary"),
        CheckConstraint("target_type IN ('WALLET', 'BENEFICIARY')", name="allocation_rules_target_type_valid"),
        CheckConstraint("allocation_type IN ('FIXED_AMOUNT', 'PERCENTAGE')", name="allocation_rules_alloc_type_valid"),
        CheckConstraint(
            "((target_type = 'WALLET' AND target_wallet_id IS NOT NULL AND target_beneficiary_id IS NULL) OR "
            "(target_type = 'BENEFICIARY' AND target_beneficiary_id IS NOT NULL AND target_wallet_id IS NULL))",
            name="allocation_rules_exclusive_target",
        ),
        CheckConstraint(
            f"(fixed_amount_kobo IS NULL OR (fixed_amount_kobo > 0 AND fixed_amount_kobo <= {MAX_SINGLE_MONETARY_KOBO}))",
            name="allocation_rules_fixed_bounds",
        ),
        CheckConstraint(
            "(percentage_bps IS NULL OR (percentage_bps >= 1 AND percentage_bps <= 10000))",
            name="allocation_rules_bps_bounds",
        ),
        CheckConstraint(
            "((allocation_type = 'FIXED_AMOUNT' AND fixed_amount_kobo IS NOT NULL AND percentage_bps IS NULL) OR "
            "(allocation_type = 'PERCENTAGE' AND percentage_bps IS NOT NULL AND fixed_amount_kobo IS NULL))",
            name="allocation_rules_exclusive_amount",
        ),
        CheckConstraint("priority >= 1 AND priority <= 10", name="allocation_rules_priority_range"),
        CheckConstraint("status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED')", name="allocation_rules_status_valid"),
        ForeignKeyConstraint(
            ["target_wallet_id", "user_id"],
            ["wallets.id", "wallets.user_id"],
            name="fk_allocation_rules_wallet_user",
        ),
        ForeignKeyConstraint(
            ["target_beneficiary_id", "user_id"],
            ["beneficiaries.id", "beneficiaries.user_id"],
            name="fk_allocation_rules_beneficiary_user",
        ),
        Index(
            "uq_allocation_rules_one_per_wallet",
            "user_id",
            "target_wallet_id",
            unique=True,
            postgresql_where=text("target_wallet_id IS NOT NULL AND deleted_at IS NULL AND status != 'ARCHIVED'"),
        ),
        Index(
            "uq_allocation_rules_one_per_beneficiary",
            "user_id",
            "target_beneficiary_id",
            unique=True,
            postgresql_where=text("target_beneficiary_id IS NOT NULL AND deleted_at IS NULL AND status != 'ARCHIVED'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    target_type: Mapped[str] = mapped_column(String(24), nullable=False)
    target_wallet_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    target_beneficiary_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    allocation_type: Mapped[str] = mapped_column(String(24), nullable=False)
    fixed_amount_kobo: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    percentage_bps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    priority: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, server_default="DRAFT")
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("NOW()"))
