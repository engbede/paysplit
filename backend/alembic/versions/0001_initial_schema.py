"""Initial PaySplit 28-entity schema, paysplit_app privileges, and financial triggers.

Revision ID: 0001_initial_schema
Revises: None
Create Date: 2026-12-09
"""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0001_initial_schema"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

MAX_KOBO = 922_337_203_685_477
KYC_STATUSES_SQL = (
    "('NOT_STARTED', 'IN_PROGRESS', 'PENDING_REVIEW', 'ACTION_REQUIRED', "
    "'APPROVED', 'REJECTED', 'RE_VERIFICATION_REQUIRED')"
)

MUTABLE_TABLES = (
    "users",
    "email_verification_tokens",
    "password_reset_tokens",
    "refresh_sessions",
    "kyc_verifications",
    "idempotency_records",
    "outbox_jobs",
    "virtual_accounts",
    "wallets",
    "beneficiaries",
    "allocation_rules",
    "salary_payments",
    "wallet_salary_returns",
    "split_executions",
    "split_execution_items",
    "webhook_events",
    "reconciliation_conflicts",
    "notification_preferences",
    "notifications",
)

IMMUTABLE_TABLES = (
    "ledger_journals",
    "ledger_entries",
    "collection_refund_events",
    "salary_funding_adjustments",
    "payout_reversal_events",
    "payout_reversal_funding_restorations",
    "audit_logs",
)

ALL_TABLES_DROP_ORDER = (
    "audit_logs",
    "notifications",
    "notification_preferences",
    "salary_funding_adjustments",
    "reconciliation_conflicts",
    "payout_reversal_funding_restorations",
    "payout_reversal_events",
    "payout_transfers",
    "split_execution_items",
    "split_execution_funding_sources",
    "split_executions",
    "wallet_salary_returns",
    "collection_refund_events",
    "salary_payments",
    "allocation_rules",
    "beneficiaries",
    "ledger_entries",
    "wallets",
    "virtual_accounts",
    "ledger_journals",
    "webhook_events",
    "outbox_jobs",
    "idempotency_records",
    "kyc_verifications",
    "refresh_sessions",
    "password_reset_tokens",
    "email_verification_tokens",
    "users",
)


def _uuid_col() -> sa.Column:
    return sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False)


def upgrade() -> None:
    # 1. Idempotent runtime role bootstrap for Neon / CI compatibility (never owner/superuser)
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'paysplit_app') THEN
                CREATE ROLE paysplit_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
            END IF;
        END
        $$;
        """
    )

    # #1 users
    op.create_table(
        "users",
        _uuid_col(),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("password_hash", sa.String(255), nullable=False),
        sa.Column("first_name", sa.String(100), nullable=False),
        sa.Column("last_name", sa.String(100), nullable=False),
        sa.Column("country_code", sa.String(2), nullable=False, server_default="NG"),
        sa.Column("phone", sa.String(32), nullable=True),
        sa.Column("role", sa.String(16), nullable=False, server_default="USER"),
        sa.Column("admin_tier", sa.String(32), nullable=True),
        sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("kyc_status", sa.String(32), nullable=False, server_default="NOT_STARTED"),
        sa.Column("onboarding_step", sa.String(64), nullable=False, server_default="EMAIL_VERIFICATION"),
        sa.Column("expected_salary_day", sa.SmallInteger(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("email", name="uq_users_email"),
        sa.CheckConstraint("role IN ('USER', 'ADMIN')", name="ck_users_users_role_valid"),
        sa.CheckConstraint(
            "((role = 'USER' AND admin_tier IS NULL) OR (role = 'ADMIN' AND admin_tier IN ('STANDARD_ADMIN', 'FINANCE_ADMIN')))",
            name="ck_users_users_role_admin_tier_parity",
        ),
        sa.CheckConstraint(f"kyc_status IN {KYC_STATUSES_SQL}", name="ck_users_users_kyc_status_valid"),
        sa.CheckConstraint(
            "expected_salary_day IS NULL OR (expected_salary_day >= 1 AND expected_salary_day <= 31)",
            name="ck_users_users_expected_salary_day_range",
        ),
    )

    # #2 email_verification_tokens
    op.create_table(
        "email_verification_tokens",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_hash", sa.String(128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("token_hash", name="uq_email_verification_tokens_token_hash"),
    )

    # #3 password_reset_tokens
    op.create_table(
        "password_reset_tokens",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("portal_scope", sa.String(16), nullable=False),
        sa.Column("token_hash", sa.String(128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("token_hash", name="uq_password_reset_tokens_token_hash"),
        sa.CheckConstraint(
            "portal_scope IN ('USER', 'ADMIN')",
            name="ck_password_reset_tokens_password_reset_tokens_portal_scope_valid",
        ),
    )

    # #4 refresh_sessions
    op.create_table(
        "refresh_sessions",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("family_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.String(128), nullable=False),
        sa.Column("replaced_by_session_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("refresh_sessions.id"), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_reason", sa.String(128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("token_hash", name="uq_refresh_sessions_token_hash"),
    )

    # #5 kyc_verifications
    op.create_table(
        "kyc_verifications",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("country_code", sa.String(2), nullable=False),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("id_type", sa.String(32), nullable=False),
        sa.Column("id_number_hash", sa.String(128), nullable=False),
        sa.Column("hash_key_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("id_number_masked", sa.String(32), nullable=False),
        sa.Column("international_fields_json", postgresql.JSONB(), nullable=True),
        sa.Column("liveness_required", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("liveness_passed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("challenge_code_required", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("provider_reference", sa.String(128), nullable=True),
        sa.Column("rejection_reason", sa.Text(), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("provider_reference", name="uq_kyc_verifications_provider_reference"),
        sa.CheckConstraint(f"status IN {KYC_STATUSES_SQL}", name="ck_kyc_verifications_kyc_verifications_status_valid"),
        sa.CheckConstraint("hash_key_version >= 1", name="ck_kyc_verifications_kyc_verifications_hash_key_version_pos"),
    )

    # #6 idempotency_records
    op.create_table(
        "idempotency_records",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("scope", sa.String(64), nullable=False),
        sa.Column("idempotency_key", sa.String(255), nullable=False),
        sa.Column("request_fingerprint_sha256", sa.String(64), nullable=False),
        sa.Column("status", sa.String(40), nullable=False),
        sa.Column("linked_resource_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("response_status_code", sa.Integer(), nullable=True),
        sa.Column("response_body_json", postgresql.JSONB(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.CheckConstraint(
            "status IN ('IN_PROGRESS', 'COMPLETED', 'UNCERTAIN_PENDING_RECONCILIATION', 'FAILED_BEFORE_DISPATCH')",
            name="ck_idempotency_records_idempotency_records_status_valid",
        ),
    )
    op.create_index(
        "uq_idempotency_authenticated",
        "idempotency_records",
        ["user_id", "scope", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text("user_id IS NOT NULL"),
    )
    op.create_index(
        "uq_idempotency_anonymous",
        "idempotency_records",
        ["scope", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text("user_id IS NULL"),
    )

    # #7 outbox_jobs
    op.create_table(
        "outbox_jobs",
        _uuid_col(),
        sa.Column("job_type", sa.String(32), nullable=False),
        sa.Column("aggregate_type", sa.String(64), nullable=False),
        sa.Column("aggregate_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("external_idempotency_key", sa.String(255), nullable=False),
        sa.Column("payload_json", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="PENDING"),
        sa.Column("claim_generation", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("claim_fencing_token", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("claimed_by_worker_id", sa.String(128), nullable=True),
        sa.Column("claimed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("max_attempts", sa.Integer(), nullable=False, server_default=sa.text("5")),
        sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("dead_lettered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("external_idempotency_key", name="uq_outbox_jobs_external_idempotency_key"),
        sa.CheckConstraint(
            "job_type IN ('WEBHOOK_PROCESS', 'EMAIL_DISPATCH', 'PAYOUT_DISPATCH', 'RECONCILIATION_CHECK', 'MONTHLY_SUMMARY')",
            name="ck_outbox_jobs_outbox_jobs_job_type_valid",
        ),
        sa.CheckConstraint(
            "status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'DEAD_LETTER')",
            name="ck_outbox_jobs_outbox_jobs_status_valid",
        ),
        sa.CheckConstraint("claim_generation >= 0", name="ck_outbox_jobs_outbox_jobs_claim_generation_nonneg"),
        sa.CheckConstraint(
            "((status = 'PROCESSING' AND claim_generation >= 1 AND claim_fencing_token IS NOT NULL "
            "AND claimed_by_worker_id IS NOT NULL AND claimed_at IS NOT NULL AND lease_expires_at IS NOT NULL) OR "
            "(status != 'PROCESSING' AND claim_fencing_token IS NULL AND claimed_by_worker_id IS NULL "
            "AND claimed_at IS NULL AND lease_expires_at IS NULL))",
            name="ck_outbox_jobs_outbox_jobs_processing_lease_parity",
        ),
        sa.CheckConstraint(
            "attempt_count >= 0 AND max_attempts >= 1 AND attempt_count <= max_attempts",
            name="ck_outbox_jobs_outbox_jobs_attempt_bounds",
        ),
        sa.CheckConstraint(
            "((status = 'DEAD_LETTER' AND dead_lettered_at IS NOT NULL) OR "
            "(status != 'DEAD_LETTER' AND dead_lettered_at IS NULL))",
            name="ck_outbox_jobs_outbox_jobs_dlq_timestamp_parity",
        ),
    )

    # #24 webhook_events (created before refund/reversal/conflict children)
    op.create_table(
        "webhook_events",
        _uuid_col(),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("provider_event_key", sa.String(255), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("signature_valid", sa.Boolean(), nullable=False),
        sa.Column("processing_status", sa.String(32), nullable=False),
        sa.Column("payload_redacted_json", postgresql.JSONB(), nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("provider", "provider_event_key", name="uq_webhook_events_provider_key"),
    )

    # #19 ledger_journals
    op.create_table(
        "ledger_journals",
        _uuid_col(),
        sa.Column("idempotency_key", sa.String(255), nullable=False),
        sa.Column("event_type", sa.String(48), nullable=False),
        sa.Column("reference_type", sa.String(48), nullable=False),
        sa.Column("reference_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("idempotency_key", name="uq_ledger_journals_idempotency_key"),
    )

    # #8 virtual_accounts
    op.create_table(
        "virtual_accounts",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("provider_customer_code", sa.String(128), nullable=False),
        sa.Column("provider_account_id", sa.String(128), nullable=False),
        sa.Column("account_number", sa.String(32), nullable=False),
        sa.Column("bank_name", sa.String(128), nullable=False),
        sa.Column("bank_slug", sa.String(64), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("provider_account_id", name="uq_virtual_accounts_provider_account_id"),
        sa.UniqueConstraint("id", "user_id", name="uq_virtual_accounts_id_user"),
    )

    # #9 wallets
    op.create_table(
        "wallets",
        _uuid_col(),
        sa.Column("account_scope", sa.String(16), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("wallet_type", sa.String(40), nullable=False),
        sa.Column("category", sa.String(64), nullable=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("target_amount_kobo", sa.BigInteger(), nullable=True),
        sa.Column("currency", sa.String(3), nullable=False, server_default="NGN"),
        sa.Column("balance_kobo", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", name="uq_wallets_id_user"),
        sa.UniqueConstraint("id", "user_id", "account_scope", "wallet_type", name="uq_wallets_id_user_scope_type"),
        sa.CheckConstraint(
            "("
            "(account_scope = 'USER' AND user_id IS NOT NULL AND balance_kobo >= 0 "
            "AND wallet_type IN ('SALARY_CLEARING', 'USER_SAVINGS', 'PAYOUT_IN_TRANSIT', 'NON_SALARY_HOLD')) "
            "OR "
            "(account_scope = 'SYSTEM' AND user_id IS NULL "
            "AND wallet_type IN ('COLLECTION_CLEARING', 'EXTERNAL_SETTLEMENT_CONTROL', "
            "'PROVIDER_FEE_WITHHELD', 'PROVIDER_FEE_EXPENSE', 'PAYSPLIT_FEE_REVENUE', "
            "'RECONCILIATION_SUSPENSE', 'PROVIDER_RECEIVABLE', 'PLATFORM_LOSS_WRITEOFF'))"
            ")",
            name="ck_wallets_wallets_chart_of_accounts_scope",
        ),
        sa.CheckConstraint(
            f"target_amount_kobo IS NULL OR (target_amount_kobo > 0 AND target_amount_kobo <= {MAX_KOBO})",
            name="ck_wallets_wallets_target_amount_bounds",
        ),
    )
    op.create_index(
        "uq_wallets_system_type",
        "wallets",
        ["wallet_type"],
        unique=True,
        postgresql_where=sa.text("account_scope = 'SYSTEM'"),
    )
    op.create_index(
        "uq_wallets_user_control_types",
        "wallets",
        ["user_id", "wallet_type"],
        unique=True,
        postgresql_where=sa.text("wallet_type IN ('SALARY_CLEARING', 'PAYOUT_IN_TRANSIT', 'NON_SALARY_HOLD') AND deleted_at IS NULL"),
    )
    op.create_index(
        "uq_wallets_user_savings_name",
        "wallets",
        ["user_id", sa.text("LOWER(name)")],
        unique=True,
        postgresql_where=sa.text("wallet_type = 'USER_SAVINGS' AND deleted_at IS NULL"),
    )

    # #20 ledger_entries
    op.create_table(
        "ledger_entries",
        _uuid_col(),
        sa.Column("journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), nullable=False),
        sa.Column("wallet_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("wallets.id"), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("direction", sa.String(16), nullable=False),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("balance_after_kobo", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.CheckConstraint("direction IN ('DEBIT', 'CREDIT')", name="ck_ledger_entries_ledger_entries_direction_valid"),
        sa.CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_KOBO}",
            name="ck_ledger_entries_ledger_entries_amount_bounds",
        ),
    )

    # #10 beneficiaries
    op.create_table(
        "beneficiaries",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("category", sa.String(64), nullable=True),
        sa.Column("bank_code", sa.String(32), nullable=False),
        sa.Column("bank_name", sa.String(128), nullable=False),
        sa.Column("account_number_encrypted", sa.Text(), nullable=False),
        sa.Column("enc_key_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("account_number_hash", sa.String(128), nullable=False),
        sa.Column("hash_key_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("account_number_masked", sa.String(32), nullable=False),
        sa.Column("account_name", sa.String(160), nullable=False),
        sa.Column("default_narration", sa.String(200), nullable=True),
        sa.Column("provider", sa.String(32), nullable=False, server_default="paystack"),
        sa.Column("provider_recipient_code", sa.String(128), nullable=True),
        sa.Column("recipient_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", name="uq_beneficiaries_id_user"),
        sa.CheckConstraint("enc_key_version >= 1 AND hash_key_version >= 1", name="ck_beneficiaries_beneficiaries_key_versions_pos"),
    )
    op.create_index(
        "uq_beneficiaries_user_bank_hash",
        "beneficiaries",
        ["user_id", "bank_code", "account_number_hash"],
        unique=True,
        postgresql_where=sa.text("deleted_at IS NULL"),
    )

    # #11 allocation_rules
    op.create_table(
        "allocation_rules",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("target_type", sa.String(24), nullable=False),
        sa.Column("target_wallet_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("target_beneficiary_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("allocation_type", sa.String(24), nullable=False),
        sa.Column("fixed_amount_kobo", sa.BigInteger(), nullable=True),
        sa.Column("percentage_bps", sa.Integer(), nullable=True),
        sa.Column("priority", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="DRAFT"),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", name="uq_allocation_rules_id_user"),
        sa.UniqueConstraint("id", "user_id", "target_type", name="uq_allocation_rules_id_user_type"),
        sa.UniqueConstraint("id", "user_id", "target_wallet_id", name="uq_allocation_rules_id_user_wallet"),
        sa.UniqueConstraint("id", "user_id", "target_beneficiary_id", name="uq_allocation_rules_id_user_beneficiary"),
        sa.CheckConstraint("target_type IN ('WALLET', 'BENEFICIARY')", name="ck_allocation_rules_allocation_rules_target_type_valid"),
        sa.CheckConstraint("allocation_type IN ('FIXED_AMOUNT', 'PERCENTAGE')", name="ck_allocation_rules_allocation_rules_alloc_type_valid"),
        sa.CheckConstraint(
            "((target_type = 'WALLET' AND target_wallet_id IS NOT NULL AND target_beneficiary_id IS NULL) OR "
            "(target_type = 'BENEFICIARY' AND target_beneficiary_id IS NOT NULL AND target_wallet_id IS NULL))",
            name="ck_allocation_rules_allocation_rules_exclusive_target",
        ),
        sa.CheckConstraint(
            f"(fixed_amount_kobo IS NULL OR (fixed_amount_kobo > 0 AND fixed_amount_kobo <= {MAX_KOBO}))",
            name="ck_allocation_rules_allocation_rules_fixed_bounds",
        ),
        sa.CheckConstraint(
            "(percentage_bps IS NULL OR (percentage_bps >= 1 AND percentage_bps <= 10000))",
            name="ck_allocation_rules_allocation_rules_bps_bounds",
        ),
        sa.CheckConstraint(
            "((allocation_type = 'FIXED_AMOUNT' AND fixed_amount_kobo IS NOT NULL AND percentage_bps IS NULL) OR "
            "(allocation_type = 'PERCENTAGE' AND percentage_bps IS NOT NULL AND fixed_amount_kobo IS NULL))",
            name="ck_allocation_rules_allocation_rules_exclusive_amount",
        ),
        sa.CheckConstraint("priority >= 1 AND priority <= 10", name="ck_allocation_rules_allocation_rules_priority_range"),
        sa.CheckConstraint("status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED')", name="ck_allocation_rules_allocation_rules_status_valid"),
        sa.ForeignKeyConstraint(["target_wallet_id", "user_id"], ["wallets.id", "wallets.user_id"], name="fk_allocation_rules_wallet_user"),
        sa.ForeignKeyConstraint(["target_beneficiary_id", "user_id"], ["beneficiaries.id", "beneficiaries.user_id"], name="fk_allocation_rules_beneficiary_user"),
    )
    op.create_index(
        "uq_allocation_rules_one_per_wallet",
        "allocation_rules",
        ["user_id", "target_wallet_id"],
        unique=True,
        postgresql_where=sa.text("target_wallet_id IS NOT NULL AND deleted_at IS NULL AND status != 'ARCHIVED'"),
    )
    op.create_index(
        "uq_allocation_rules_one_per_beneficiary",
        "allocation_rules",
        ["user_id", "target_beneficiary_id"],
        unique=True,
        postgresql_where=sa.text("target_beneficiary_id IS NOT NULL AND deleted_at IS NULL AND status != 'ARCHIVED'"),
    )

    # #12 salary_payments
    op.create_table(
        "salary_payments",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("virtual_account_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("provider_reference", sa.String(128), nullable=False),
        sa.Column("gross_amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("provider_fee_kobo", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("net_amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("unallocated_available_kobo", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("classification", sa.String(32), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("inflow_journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=True),
        sa.Column("classification_journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=True),
        sa.Column("is_admin_test_payin", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("initiated_by_admin_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", name="uq_salary_payments_id_user"),
        sa.UniqueConstraint("provider", "provider_reference", name="uq_salary_payments_provider_ref"),
        sa.CheckConstraint(
            f"(gross_amount_kobo > 0 AND gross_amount_kobo <= {MAX_KOBO} "
            f"AND provider_fee_kobo >= 0 AND provider_fee_kobo <= {MAX_KOBO} "
            f"AND net_amount_kobo > 0 AND net_amount_kobo <= {MAX_KOBO} "
            "AND gross_amount_kobo = provider_fee_kobo + net_amount_kobo "
            "AND unallocated_available_kobo >= 0)",
            name="ck_salary_payments_salary_payments_amount_bounds",
        ),
        sa.CheckConstraint(
            "("
            "(classification = 'PENDING_CLASSIFICATION' AND status = 'HELD_UNCLASSIFIED') OR "
            "(classification = 'CONFIRMED_SALARY' AND status IN ('CONFIRMED', 'REFUNDED')) OR "
            "(classification = 'NON_SALARY_CREDIT' AND status IN ('NON_SALARY_CREDIT', 'REFUNDED'))"
            ")",
            name="ck_salary_payments_salary_payments_classification_status_parity",
        ),
        sa.ForeignKeyConstraint(["virtual_account_id", "user_id"], ["virtual_accounts.id", "virtual_accounts.user_id"], name="fk_salary_payments_va_user"),
    )

    # #13 collection_refund_events
    op.create_table(
        "collection_refund_events",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("salary_payment_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("provider_dispute_reference", sa.String(128), nullable=True),
        sa.Column("provider_refund_reference", sa.String(128), nullable=True),
        sa.Column("gross_refund_kobo", sa.BigInteger(), nullable=False),
        sa.Column("recovered_from_user_kobo", sa.BigInteger(), nullable=False),
        sa.Column("shortfall_suspense_kobo", sa.BigInteger(), nullable=False),
        sa.Column("source_account_type", sa.String(24), nullable=False),
        sa.Column("journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=False),
        sa.Column("webhook_event_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("webhook_events.id"), nullable=True),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", "salary_payment_id", name="uq_collection_refund_events_workflow"),
        sa.CheckConstraint(
            f"(gross_refund_kobo > 0 AND gross_refund_kobo <= {MAX_KOBO} "
            f"AND recovered_from_user_kobo >= 0 AND recovered_from_user_kobo <= {MAX_KOBO} "
            f"AND shortfall_suspense_kobo >= 0 AND shortfall_suspense_kobo <= {MAX_KOBO} "
            "AND gross_refund_kobo = recovered_from_user_kobo + shortfall_suspense_kobo)",
            name="ck_collection_refund_events_collection_refund_events_amount_bounds",
        ),
        sa.CheckConstraint(
            "source_account_type IN ('NON_SALARY_HOLD', 'SALARY_CLEARING')",
            name="ck_collection_refund_events_collection_refund_events_source_account_valid",
        ),
        sa.ForeignKeyConstraint(["salary_payment_id", "user_id"], ["salary_payments.id", "salary_payments.user_id"], name="fk_collection_refund_salary_user"),
    )
    op.create_index(
        "uq_collection_refund_provider_ref",
        "collection_refund_events",
        ["provider", "provider_refund_reference"],
        unique=True,
        postgresql_where=sa.text("provider_refund_reference IS NOT NULL"),
    )
    op.create_index(
        "uq_collection_refund_webhook_event",
        "collection_refund_events",
        ["webhook_event_id"],
        unique=True,
        postgresql_where=sa.text("webhook_event_id IS NOT NULL"),
    )

    # #15 wallet_salary_returns
    op.create_table(
        "wallet_salary_returns",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("source_wallet_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_account_scope", sa.String(16), nullable=False, server_default="USER"),
        sa.Column("source_wallet_type", sa.String(40), nullable=False, server_default="USER_SAVINGS"),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("unallocated_available_kobo", sa.BigInteger(), nullable=False),
        sa.Column("journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", name="uq_wallet_salary_returns_id_user"),
        sa.CheckConstraint("source_account_scope = 'USER'", name="ck_wallet_salary_returns_wallet_salary_returns_scope_user"),
        sa.CheckConstraint("source_wallet_type = 'USER_SAVINGS'", name="ck_wallet_salary_returns_wallet_salary_returns_type_savings"),
        sa.CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_KOBO}",
            name="ck_wallet_salary_returns_wallet_salary_returns_amount_bounds",
        ),
        sa.CheckConstraint(
            "unallocated_available_kobo >= 0 AND unallocated_available_kobo <= amount_kobo",
            name="ck_wallet_salary_returns_wallet_salary_returns_available_bounds",
        ),
        sa.ForeignKeyConstraint(
            ["source_wallet_id", "user_id", "source_account_scope", "source_wallet_type"],
            ["wallets.id", "wallets.user_id", "wallets.account_scope", "wallets.wallet_type"],
            name="fk_wallet_salary_returns_user_savings",
        ),
    )

    # #16 split_executions
    op.create_table(
        "split_executions",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("salary_payment_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("execution_mode", sa.String(16), nullable=False),
        sa.Column("idempotency_key", sa.String(255), nullable=False),
        sa.Column("total_available_before_kobo", sa.BigInteger(), nullable=False),
        sa.Column("total_allocated_kobo", sa.BigInteger(), nullable=False),
        sa.Column("unallocated_remainder_kobo", sa.BigInteger(), nullable=False),
        sa.Column("applied_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("skipped_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("failed_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("reversed_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("executed_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("idempotency_key", name="uq_split_executions_idempotency_key"),
        sa.UniqueConstraint("id", "user_id", name="uq_split_executions_id_user"),
        sa.CheckConstraint("execution_mode IN ('AUTOMATIC', 'MANUAL')", name="ck_split_executions_split_executions_mode_valid"),
        sa.CheckConstraint(
            "status IN ('PENDING', 'SUCCESSFUL', 'PARTIALLY_COMPLETED', 'FAILED')",
            name="ck_split_executions_split_executions_status_valid",
        ),
        sa.CheckConstraint(
            "(total_available_before_kobo >= 0 AND total_allocated_kobo >= 0 AND unallocated_remainder_kobo >= 0 "
            "AND total_allocated_kobo <= total_available_before_kobo "
            "AND total_available_before_kobo = total_allocated_kobo + unallocated_remainder_kobo)",
            name="ck_split_executions_split_executions_totals_balance",
        ),
        sa.ForeignKeyConstraint(["salary_payment_id", "user_id"], ["salary_payments.id", "salary_payments.user_id"], name="fk_split_executions_salary_user"),
    )
    op.create_index(
        "uq_split_executions_auto_per_salary",
        "split_executions",
        ["salary_payment_id"],
        unique=True,
        postgresql_where=sa.text("execution_mode = 'AUTOMATIC'"),
    )

    # #17 split_execution_funding_sources
    op.create_table(
        "split_execution_funding_sources",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("split_execution_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("funding_source_type", sa.String(32), nullable=False),
        sa.Column("salary_payment_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("wallet_salary_return_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("amount_drawn_kobo", sa.BigInteger(), nullable=False),
        sa.Column("restored_kobo", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("source_principal_kobo_snapshot", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint(
            "id",
            "user_id",
            "split_execution_id",
            "funding_source_type",
            name="uq_split_exec_funding_src_workflow",
        ),
        sa.CheckConstraint(
            "funding_source_type IN ('SALARY_PAYMENT', 'WALLET_SALARY_RETURN')",
            name="ck_split_execution_funding_sources_sefs_funding_source_type_valid",
        ),
        sa.CheckConstraint(
            f"(amount_drawn_kobo > 0 AND amount_drawn_kobo <= {MAX_KOBO} "
            "AND restored_kobo >= 0 AND restored_kobo <= amount_drawn_kobo "
            f"AND source_principal_kobo_snapshot > 0 AND source_principal_kobo_snapshot <= {MAX_KOBO})",
            name="ck_split_execution_funding_sources_sefs_amount_bounds",
        ),
        sa.CheckConstraint(
            "("
            "(funding_source_type = 'SALARY_PAYMENT' AND salary_payment_id IS NOT NULL AND wallet_salary_return_id IS NULL) "
            "OR "
            "(funding_source_type = 'WALLET_SALARY_RETURN' AND wallet_salary_return_id IS NOT NULL AND salary_payment_id IS NULL)"
            ")",
            name="ck_split_execution_funding_sources_sefs_exclusive_source",
        ),
        sa.ForeignKeyConstraint(["split_execution_id", "user_id"], ["split_executions.id", "split_executions.user_id"], name="fk_sefs_execution_user"),
        sa.ForeignKeyConstraint(["salary_payment_id", "user_id"], ["salary_payments.id", "salary_payments.user_id"], name="fk_sefs_salary_user"),
        sa.ForeignKeyConstraint(["wallet_salary_return_id", "user_id"], ["wallet_salary_returns.id", "wallet_salary_returns.user_id"], name="fk_sefs_return_user"),
    )

    # #18 split_execution_items
    op.create_table(
        "split_execution_items",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("split_execution_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("allocation_rule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("rule_name_snapshot", sa.String(120), nullable=False),
        sa.Column("target_type_snapshot", sa.String(24), nullable=False),
        sa.Column("target_wallet_id_snapshot", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("target_beneficiary_id_snapshot", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("destination_name_snapshot", sa.String(120), nullable=False),
        sa.Column("destination_category_snapshot", sa.String(64), nullable=True),
        sa.Column("destination_bank_name_snapshot", sa.String(128), nullable=True),
        sa.Column("destination_account_masked_snapshot", sa.String(32), nullable=True),
        sa.Column("rule_priority_snapshot", sa.Integer(), nullable=False),
        sa.Column("allocation_type_snapshot", sa.String(24), nullable=False),
        sa.Column("fixed_amount_kobo_snapshot", sa.BigInteger(), nullable=True),
        sa.Column("percentage_bps_snapshot", sa.Integer(), nullable=True),
        sa.Column("computed_amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("skip_reason", sa.String(128), nullable=True),
        sa.Column("failure_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", "split_execution_id", name="uq_sei_workflow"),
        sa.UniqueConstraint("id", "user_id", "split_execution_id", "target_beneficiary_id_snapshot", name="uq_sei_beneficiary_workflow"),
        sa.CheckConstraint("target_type_snapshot IN ('WALLET', 'BENEFICIARY')", name="ck_split_execution_items_sei_target_type_valid"),
        sa.CheckConstraint("allocation_type_snapshot IN ('FIXED_AMOUNT', 'PERCENTAGE')", name="ck_split_execution_items_sei_alloc_type_valid"),
        sa.CheckConstraint(
            "status IN ('APPLIED', 'SKIPPED_INSUFFICIENT_FUNDS', 'PENDING', 'FAILED', 'PARTIALLY_REVERSED', 'REVERSED')",
            name="ck_split_execution_items_sei_status_valid",
        ),
        sa.CheckConstraint(
            f"((fixed_amount_kobo_snapshot IS NULL OR (fixed_amount_kobo_snapshot > 0 AND fixed_amount_kobo_snapshot <= {MAX_KOBO})) "
            "AND (percentage_bps_snapshot IS NULL OR (percentage_bps_snapshot >= 1 AND percentage_bps_snapshot <= 10000)) "
            f"AND computed_amount_kobo >= 0 AND computed_amount_kobo <= {MAX_KOBO})",
            name="ck_split_execution_items_sei_amount_bounds",
        ),
        sa.CheckConstraint(
            "("
            "(target_type_snapshot = 'WALLET' AND target_wallet_id_snapshot IS NOT NULL AND target_beneficiary_id_snapshot IS NULL) "
            "OR "
            "(target_type_snapshot = 'BENEFICIARY' AND target_beneficiary_id_snapshot IS NOT NULL AND target_wallet_id_snapshot IS NULL)"
            ")",
            name="ck_split_execution_items_sei_exclusive_target",
        ),
        sa.ForeignKeyConstraint(["split_execution_id", "user_id"], ["split_executions.id", "split_executions.user_id"], name="fk_sei_execution_user"),
        sa.ForeignKeyConstraint(
            ["allocation_rule_id", "user_id", "target_type_snapshot"],
            ["allocation_rules.id", "allocation_rules.user_id", "allocation_rules.target_type"],
            name="fk_sei_rule_type",
        ),
        sa.ForeignKeyConstraint(
            ["allocation_rule_id", "user_id", "target_wallet_id_snapshot"],
            ["allocation_rules.id", "allocation_rules.user_id", "allocation_rules.target_wallet_id"],
            name="fk_sei_rule_wallet",
        ),
        sa.ForeignKeyConstraint(["target_wallet_id_snapshot", "user_id"], ["wallets.id", "wallets.user_id"], name="fk_sei_wallet_user"),
        sa.ForeignKeyConstraint(
            ["allocation_rule_id", "user_id", "target_beneficiary_id_snapshot"],
            ["allocation_rules.id", "allocation_rules.user_id", "allocation_rules.target_beneficiary_id"],
            name="fk_sei_rule_beneficiary",
        ),
        sa.ForeignKeyConstraint(["target_beneficiary_id_snapshot", "user_id"], ["beneficiaries.id", "beneficiaries.user_id"], name="fk_sei_beneficiary_user"),
    )

    # #21 payout_transfers
    op.create_table(
        "payout_transfers",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("split_execution_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("split_execution_item_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("beneficiary_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("total_reversed_kobo", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("fee_kobo", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("idempotency_reference", sa.String(255), nullable=False),
        sa.Column("provider", sa.String(32), nullable=False, server_default="paystack"),
        sa.Column("provider_transfer_code", sa.String(128), nullable=True),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("failure_reason", sa.Text(), nullable=True),
        sa.Column("last_reconciled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("split_execution_item_id", name="uq_payout_transfers_split_execution_item_id"),
        sa.UniqueConstraint("idempotency_reference", name="uq_payout_transfers_idempotency_reference"),
        sa.UniqueConstraint("id", "user_id", "split_execution_item_id", "split_execution_id", name="uq_payout_transfers_workflow"),
        sa.UniqueConstraint("id", "user_id", "split_execution_id", name="uq_payout_transfers_id_user_exec"),
        sa.CheckConstraint(
            f"(amount_kobo > 0 AND amount_kobo <= {MAX_KOBO} "
            "AND total_reversed_kobo >= 0 AND total_reversed_kobo <= amount_kobo "
            f"AND fee_kobo >= 0 AND fee_kobo <= {MAX_KOBO})",
            name="ck_payout_transfers_payout_transfers_amount_bounds",
        ),
        sa.CheckConstraint(
            "status IN ('INITIATED', 'OTP_REQUIRED', 'PENDING', 'UNCERTAIN', 'SUCCESS', "
            "'PARTIALLY_REVERSED', 'REVERSED', 'FAILED', 'RECONCILIATION_CONFLICT')",
            name="ck_payout_transfers_payout_transfers_status_valid",
        ),
        sa.ForeignKeyConstraint(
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

    # #22 payout_reversal_events
    op.create_table(
        "payout_reversal_events",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("payout_transfer_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("split_execution_item_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("split_execution_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("reversal_type", sa.String(32), nullable=False),
        sa.Column("journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=False),
        sa.Column("webhook_event_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("webhook_events.id"), nullable=True),
        sa.Column("provider_reversal_reference", sa.String(128), nullable=True),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("is_full_reversal", sa.Boolean(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("id", "user_id", "split_execution_id", name="uq_payout_reversal_events_id_user_exec"),
        sa.UniqueConstraint("id", "user_id", "payout_transfer_id", "split_execution_id", name="uq_pre_workflow"),
        sa.CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_KOBO}",
            name="ck_payout_reversal_events_payout_reversal_events_amount_bounds",
        ),
        sa.CheckConstraint(
            "reversal_type IN ('PRE_SETTLEMENT_FAILURE', 'POST_SETTLEMENT_REVERSAL', 'PARTIAL_REVERSAL')",
            name="ck_payout_reversal_events_payout_reversal_events_type_valid",
        ),
        sa.CheckConstraint(
            "((reversal_type IN ('PRE_SETTLEMENT_FAILURE', 'POST_SETTLEMENT_REVERSAL') AND is_full_reversal = TRUE) OR "
            "(reversal_type = 'PARTIAL_REVERSAL' AND is_full_reversal = FALSE))",
            name="ck_payout_reversal_events_payout_reversal_events_is_full_parity",
        ),
        sa.ForeignKeyConstraint(
            ["payout_transfer_id", "user_id", "split_execution_item_id", "split_execution_id"],
            [
                "payout_transfers.id",
                "payout_transfers.user_id",
                "payout_transfers.split_execution_item_id",
                "payout_transfers.split_execution_id",
            ],
            name="fk_pre_payout_workflow",
        ),
    )
    op.create_index(
        "uq_pre_single_full_reversal",
        "payout_reversal_events",
        ["payout_transfer_id"],
        unique=True,
        postgresql_where=sa.text("is_full_reversal = TRUE"),
    )
    op.create_index(
        "uq_pre_provider_ref",
        "payout_reversal_events",
        ["provider_reversal_reference"],
        unique=True,
        postgresql_where=sa.text("provider_reversal_reference IS NOT NULL"),
    )

    # #23 payout_reversal_funding_restorations
    op.create_table(
        "payout_reversal_funding_restorations",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("payout_reversal_event_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("split_execution_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("split_execution_funding_source_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("funding_source_type", sa.String(32), nullable=False),
        sa.Column("salary_payment_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("wallet_salary_return_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("restored_amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("payout_reversal_event_id", "split_execution_funding_source_id", name="uq_prfr_event_source"),
        sa.CheckConstraint(
            f"restored_amount_kobo > 0 AND restored_amount_kobo <= {MAX_KOBO}",
            name="ck_payout_reversal_funding_restorations_prfr_amount_bounds",
        ),
        sa.CheckConstraint(
            "funding_source_type IN ('SALARY_PAYMENT', 'WALLET_SALARY_RETURN')",
            name="ck_payout_reversal_funding_restorations_prfr_source_type_valid",
        ),
        sa.CheckConstraint(
            "("
            "(funding_source_type = 'SALARY_PAYMENT' AND salary_payment_id IS NOT NULL AND wallet_salary_return_id IS NULL) "
            "OR "
            "(funding_source_type = 'WALLET_SALARY_RETURN' AND wallet_salary_return_id IS NOT NULL AND salary_payment_id IS NULL)"
            ")",
            name="ck_payout_reversal_funding_restorations_prfr_exclusive_source",
        ),
        sa.ForeignKeyConstraint(
            ["payout_reversal_event_id", "user_id", "split_execution_id"],
            ["payout_reversal_events.id", "payout_reversal_events.user_id", "payout_reversal_events.split_execution_id"],
            name="fk_prfr_reversal_event_workflow",
        ),
        sa.ForeignKeyConstraint(
            ["split_execution_funding_source_id", "user_id", "split_execution_id", "funding_source_type"],
            [
                "split_execution_funding_sources.id",
                "split_execution_funding_sources.user_id",
                "split_execution_funding_sources.split_execution_id",
                "split_execution_funding_sources.funding_source_type",
            ],
            name="fk_prfr_funding_source_workflow",
        ),
        sa.ForeignKeyConstraint(["salary_payment_id", "user_id"], ["salary_payments.id", "salary_payments.user_id"], name="fk_prfr_salary_user"),
        sa.ForeignKeyConstraint(["wallet_salary_return_id", "user_id"], ["wallet_salary_returns.id", "wallet_salary_returns.user_id"], name="fk_prfr_return_user"),
    )

    # #25 reconciliation_conflicts (before #14 salary_funding_adjustments due to FK from #14 -> #25)
    op.create_table(
        "reconciliation_conflicts",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("conflict_type", sa.String(40), nullable=False),
        sa.Column("payout_transfer_id", postgresql.UUID(as_uuid=True), unique=True, nullable=True),
        sa.Column("split_execution_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("restoration_event_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("salary_payment_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("collection_refund_event_id", postgresql.UUID(as_uuid=True), unique=True, nullable=True),
        sa.Column("provider_dispute_reference", sa.String(128), nullable=True),
        sa.Column("suspense_journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=False),
        sa.Column("resolution_journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=True),
        sa.Column("contradictory_webhook_event_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("webhook_events.id"), nullable=True),
        sa.Column("provider_evidence_json", postgresql.JSONB(), nullable=False),
        sa.Column("discrepancy_amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="OPEN"),
        sa.Column("resolution_notes", sa.Text(), nullable=True),
        sa.Column("resolved_by_admin_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("detected_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("id", "user_id", name="uq_reconciliation_conflicts_id_user"),
        sa.CheckConstraint(
            "conflict_type IN ('PAYOUT_CONTRADICTION', 'SALARY_CHARGEBACK_SHORTFALL', 'NON_SALARY_CHARGEBACK_SHORTFALL')",
            name="ck_reconciliation_conflicts_rc_conflict_type_valid",
        ),
        sa.CheckConstraint(
            "status IN ('OPEN', 'UNDER_INVESTIGATION', 'RESOLVED_PROVIDER_REFUND', 'RESOLVED_USER_RECOVERY', 'RESOLVED_PLATFORM_WRITEOFF')",
            name="ck_reconciliation_conflicts_rc_status_valid",
        ),
        sa.CheckConstraint(
            f"discrepancy_amount_kobo > 0 AND discrepancy_amount_kobo <= {MAX_KOBO}",
            name="ck_reconciliation_conflicts_rc_amount_bounds",
        ),
        sa.CheckConstraint(
            "("
            "(conflict_type = 'PAYOUT_CONTRADICTION' AND payout_transfer_id IS NOT NULL "
            "AND split_execution_id IS NOT NULL AND restoration_event_id IS NOT NULL "
            "AND salary_payment_id IS NULL AND collection_refund_event_id IS NULL) "
            "OR "
            "(conflict_type IN ('SALARY_CHARGEBACK_SHORTFALL', 'NON_SALARY_CHARGEBACK_SHORTFALL') "
            "AND salary_payment_id IS NOT NULL AND collection_refund_event_id IS NOT NULL "
            "AND payout_transfer_id IS NULL AND split_execution_id IS NULL AND restoration_event_id IS NULL)"
            ")",
            name="ck_reconciliation_conflicts_rc_typed_references",
        ),
        sa.ForeignKeyConstraint(
            ["payout_transfer_id", "user_id", "split_execution_id"],
            ["payout_transfers.id", "payout_transfers.user_id", "payout_transfers.split_execution_id"],
            name="fk_rc_payout_workflow",
        ),
        sa.ForeignKeyConstraint(
            ["restoration_event_id", "user_id", "payout_transfer_id", "split_execution_id"],
            [
                "payout_reversal_events.id",
                "payout_reversal_events.user_id",
                "payout_reversal_events.payout_transfer_id",
                "payout_reversal_events.split_execution_id",
            ],
            name="fk_rc_reversal_workflow",
        ),
        sa.ForeignKeyConstraint(["salary_payment_id", "user_id"], ["salary_payments.id", "salary_payments.user_id"], name="fk_rc_salary_user"),
        sa.ForeignKeyConstraint(
            ["collection_refund_event_id", "user_id", "salary_payment_id"],
            ["collection_refund_events.id", "collection_refund_events.user_id", "collection_refund_events.salary_payment_id"],
            name="fk_rc_refund_workflow",
        ),
    )
    op.create_index(
        "ix_rc_salary_dispute_lookup",
        "reconciliation_conflicts",
        ["salary_payment_id", "provider_dispute_reference"],
        unique=False,
        postgresql_where=sa.text("salary_payment_id IS NOT NULL"),
    )

    # #14 salary_funding_adjustments
    op.create_table(
        "salary_funding_adjustments",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("funding_source_type", sa.String(32), nullable=False),
        sa.Column("salary_payment_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("wallet_salary_return_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("adjustment_type", sa.String(32), nullable=False),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("journal_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("ledger_journals.id"), unique=True, nullable=False),
        sa.Column("source_wallet_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("source_account_scope", sa.String(16), nullable=True),
        sa.Column("source_wallet_type", sa.String(40), nullable=True),
        sa.Column("reconciliation_conflict_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.CheckConstraint(
            "funding_source_type IN ('SALARY_PAYMENT', 'WALLET_SALARY_RETURN')",
            name="ck_salary_funding_adjustments_salary_funding_adjustments_source_type_valid",
        ),
        sa.CheckConstraint(
            "adjustment_type IN ('CHARGEBACK_OR_REFUND', 'WALLET_TO_SALARY_RETURN', 'CONFLICT_USER_RECOVERY')",
            name="ck_salary_funding_adjustments_salary_funding_adjustments_adj_type_valid",
        ),
        sa.CheckConstraint(
            f"amount_kobo > 0 AND amount_kobo <= {MAX_KOBO}",
            name="ck_salary_funding_adjustments_salary_funding_adjustments_amount_bounds",
        ),
        sa.CheckConstraint(
            "("
            "(funding_source_type = 'SALARY_PAYMENT' AND salary_payment_id IS NOT NULL AND wallet_salary_return_id IS NULL) "
            "OR "
            "(funding_source_type = 'WALLET_SALARY_RETURN' AND wallet_salary_return_id IS NOT NULL AND salary_payment_id IS NULL "
            "AND adjustment_type = 'CONFLICT_USER_RECOVERY')"
            ")",
            name="ck_salary_funding_adjustments_salary_funding_adjustments_exclusive_source",
        ),
        sa.CheckConstraint(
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
            name="ck_salary_funding_adjustments_salary_funding_adjustments_exclusive_adj",
        ),
        sa.ForeignKeyConstraint(["salary_payment_id", "user_id"], ["salary_payments.id", "salary_payments.user_id"], name="fk_sfa_salary_user"),
        sa.ForeignKeyConstraint(["wallet_salary_return_id", "user_id"], ["wallet_salary_returns.id", "wallet_salary_returns.user_id"], name="fk_sfa_return_user"),
        sa.ForeignKeyConstraint(
            ["source_wallet_id", "user_id", "source_account_scope", "source_wallet_type"],
            ["wallets.id", "wallets.user_id", "wallets.account_scope", "wallets.wallet_type"],
            name="fk_sfa_source_wallet_savings",
        ),
        sa.ForeignKeyConstraint(["reconciliation_conflict_id", "user_id"], ["reconciliation_conflicts.id", "reconciliation_conflicts.user_id"], name="fk_sfa_conflict_user"),
    )

    # #26 notification_preferences
    op.create_table(
        "notification_preferences",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("email_salary_received", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("email_disbursement_receipt", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("email_failed_transfer_alert", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("email_monthly_split_summary", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("in_app_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("user_id", name="uq_notification_preferences_user_id"),
    )

    # #27 notifications
    op.create_table(
        "notifications",
        _uuid_col(),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("channel", sa.String(24), nullable=False),
        sa.Column("event_type", sa.String(48), nullable=False),
        sa.Column("idempotency_key", sa.String(255), nullable=False),
        sa.Column("is_mandatory", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("delivery_status", sa.String(24), nullable=False),
        sa.Column("attempt_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.UniqueConstraint("idempotency_key", name="uq_notifications_idempotency_key"),
    )

    # #28 audit_logs
    op.create_table(
        "audit_logs",
        _uuid_col(),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("actor_type", sa.String(24), nullable=False),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("resource_type", sa.String(64), nullable=False),
        sa.Column("resource_id", sa.String(128), nullable=False),
        sa.Column("ip_address", sa.String(64), nullable=True),
        sa.Column("request_id", sa.String(64), nullable=False),
        sa.Column("details_json", postgresql.JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )

    # =========================================================================
    # 2. Triggers & Functions
    # =========================================================================

    # T1: Immutability trigger (BEFORE UPDATE OR DELETE on all 7 append-only tables)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_prevent_immutable_mutation()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SET search_path = pg_catalog
        AS $$
        BEGIN
            RAISE EXCEPTION 'IMMUTABLE_TABLE_VIOLATION: table % is append-only; % is prohibited',
                TG_TABLE_NAME, TG_OP
                USING ERRCODE = '42501';
        END;
        $$;
        """
    )
    for tbl in IMMUTABLE_TABLES:
        op.execute(
            f"""
            CREATE TRIGGER trg_{tbl}_immutable
            BEFORE UPDATE OR DELETE ON public.{tbl}
            FOR EACH ROW
            EXECUTE FUNCTION public.fn_prevent_immutable_mutation();
            """
        )

    # T2: ledger_entries BEFORE INSERT user_id derivation & tenant-mismatch rejection
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_ledger_entries_populate_user_id()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SET search_path = pg_catalog
        AS $$
        DECLARE
            v_wallet_user_id UUID;
        BEGIN
            SELECT user_id
            INTO v_wallet_user_id
            FROM public.wallets
            WHERE id = NEW.wallet_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'LEDGER_ENTRY_WALLET_NOT_FOUND: wallet % does not exist', NEW.wallet_id;
            END IF;

            IF NEW.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM v_wallet_user_id THEN
                RAISE EXCEPTION 'LEDGER_ENTRY_USER_MISMATCH: provided user_id % != wallet user_id %',
                    NEW.user_id, v_wallet_user_id;
            END IF;

            NEW.user_id := v_wallet_user_id;
            RETURN NEW;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_ledger_entries_populate_user_id
        BEFORE INSERT ON public.ledger_entries
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_ledger_entries_populate_user_id();
        """
    )

    # T3: DEFERRABLE INITIALLY DEFERRED balanced-journal (COUNT >= 2, CR=DR, COUNT(DISTINCT user_id) <= 1)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_verify_ledger_journal_commit()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SET search_path = pg_catalog
        AS $$
        DECLARE
            v_journal_id UUID;
            v_count BIGINT;
            v_credit_sum NUMERIC;
            v_debit_sum NUMERIC;
            v_distinct_users BIGINT;
        BEGIN
            IF TG_TABLE_NAME = 'ledger_journals' THEN
                v_journal_id := NEW.id;
            ELSE
                v_journal_id := COALESCE(NEW.journal_id, OLD.journal_id);
            END IF;

            SELECT
                pg_catalog.count(*),
                COALESCE(pg_catalog.sum(CASE WHEN direction = 'CREDIT' THEN amount_kobo::NUMERIC ELSE 0::NUMERIC END), 0::NUMERIC),
                COALESCE(pg_catalog.sum(CASE WHEN direction = 'DEBIT'  THEN amount_kobo::NUMERIC ELSE 0::NUMERIC END), 0::NUMERIC),
                pg_catalog.count(DISTINCT user_id)
            INTO v_count, v_credit_sum, v_debit_sum, v_distinct_users
            FROM public.ledger_entries
            WHERE journal_id = v_journal_id;

            IF v_count < 2 THEN
                RAISE EXCEPTION 'LEDGER_JOURNAL_MIN_ENTRIES: journal % has % entries (minimum 2)', v_journal_id, v_count;
            END IF;
            IF v_credit_sum <> v_debit_sum THEN
                RAISE EXCEPTION 'LEDGER_JOURNAL_UNBALANCED: journal % credit % != debit %', v_journal_id, v_credit_sum, v_debit_sum;
            END IF;
            IF v_distinct_users > 1 THEN
                RAISE EXCEPTION 'LEDGER_JOURNAL_CROSS_USER: journal % spans % distinct users', v_journal_id, v_distinct_users;
            END IF;

            RETURN NULL;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_ledger_journals_verify_commit
        AFTER INSERT ON public.ledger_journals
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_ledger_journal_commit();
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_ledger_entries_verify_commit
        AFTER INSERT OR UPDATE OR DELETE ON public.ledger_entries
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_ledger_journal_commit();
        """
    )

    # T4: DEFERRABLE INITIALLY DEFERRED cumulative collection_refund_events cap
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_verify_collection_refund_cap_commit()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SET search_path = pg_catalog
        AS $$
        DECLARE
            v_salary_id UUID;
            v_net_amount NUMERIC;
            v_refund_sum NUMERIC;
        BEGIN
            v_salary_id := COALESCE(NEW.salary_payment_id, OLD.salary_payment_id);

            SELECT net_amount_kobo::NUMERIC
            INTO v_net_amount
            FROM public.salary_payments
            WHERE id = v_salary_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'COLLECTION_REFUND_SALARY_NOT_FOUND: salary_payment % missing', v_salary_id;
            END IF;

            SELECT COALESCE(pg_catalog.sum(gross_refund_kobo::NUMERIC), 0::NUMERIC)
            INTO v_refund_sum
            FROM public.collection_refund_events
            WHERE salary_payment_id = v_salary_id;

            IF v_refund_sum > v_net_amount THEN
                RAISE EXCEPTION 'COLLECTION_REFUND_CAP_EXCEEDED: salary % cumulative refund % > net_amount %',
                    v_salary_id, v_refund_sum, v_net_amount;
            END IF;

            RETURN NULL;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_collection_refund_events_cap_commit
        AFTER INSERT OR UPDATE OR DELETE ON public.collection_refund_events
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_collection_refund_cap_commit();
        """
    )

    # T5: SECURITY DEFINER trigger on payout_reversal_events updating payout_transfers.total_reversed_kobo
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_apply_payout_reversal_projection()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog
        AS $$
        DECLARE
            v_amount BIGINT;
            v_total_reversed BIGINT;
        BEGIN
            SELECT amount_kobo, total_reversed_kobo
            INTO v_amount, v_total_reversed
            FROM public.payout_transfers
            WHERE id = NEW.payout_transfer_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'PAYOUT_TRANSFER_NOT_FOUND: %', NEW.payout_transfer_id;
            END IF;

            IF NEW.is_full_reversal AND NEW.amount_kobo::NUMERIC <> v_amount::NUMERIC THEN
                RAISE EXCEPTION 'FULL_REVERSAL_AMOUNT_MISMATCH: event % != transfer %', NEW.amount_kobo, v_amount;
            END IF;

            IF (NOT NEW.is_full_reversal) AND NEW.amount_kobo::NUMERIC >= v_amount::NUMERIC THEN
                RAISE EXCEPTION 'PARTIAL_REVERSAL_AMOUNT_TOO_LARGE: partial % >= transfer %', NEW.amount_kobo, v_amount;
            END IF;

            IF (v_total_reversed::NUMERIC + NEW.amount_kobo::NUMERIC) > v_amount::NUMERIC THEN
                RAISE EXCEPTION 'REVERSAL_EXCEEDS_TRANSFER_AMOUNT: current % + new % > transfer %',
                    v_total_reversed, NEW.amount_kobo, v_amount;
            END IF;

            UPDATE public.payout_transfers
            SET total_reversed_kobo = total_reversed_kobo + NEW.amount_kobo,
                updated_at = pg_catalog.clock_timestamp()
            WHERE id = NEW.payout_transfer_id;

            RETURN NEW;
        END;
        $$;
        """
    )
    op.execute("REVOKE ALL ON FUNCTION public.fn_apply_payout_reversal_projection() FROM PUBLIC, paysplit_app;")
    op.execute(
        """
        CREATE TRIGGER trg_payout_reversal_events_apply_projection
        AFTER INSERT ON public.payout_reversal_events
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_apply_payout_reversal_projection();
        """
    )

    # T6: DEFERRABLE parity check on payout_transfers.total_reversed_kobo vs SUM(payout_reversal_events.amount_kobo)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_verify_payout_reversal_parity_commit()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SET search_path = pg_catalog
        AS $$
        DECLARE
            v_payout_id UUID;
            v_amount NUMERIC;
            v_total_reversed NUMERIC;
            v_events_sum NUMERIC;
        BEGIN
            IF TG_TABLE_NAME = 'payout_transfers' THEN
                v_payout_id := NEW.id;
            ELSE
                v_payout_id := COALESCE(NEW.payout_transfer_id, OLD.payout_transfer_id);
            END IF;

            SELECT amount_kobo::NUMERIC, total_reversed_kobo::NUMERIC
            INTO v_amount, v_total_reversed
            FROM public.payout_transfers
            WHERE id = v_payout_id;

            IF NOT FOUND THEN
                RETURN NULL;
            END IF;

            SELECT COALESCE(pg_catalog.sum(amount_kobo::NUMERIC), 0::NUMERIC)
            INTO v_events_sum
            FROM public.payout_reversal_events
            WHERE payout_transfer_id = v_payout_id;

            IF v_total_reversed <> v_events_sum OR v_total_reversed > v_amount THEN
                RAISE EXCEPTION 'PAYOUT_REVERSAL_PROJECTION_MISMATCH: payout % total_reversed % vs events_sum % (amount %)',
                    v_payout_id, v_total_reversed, v_events_sum, v_amount;
            END IF;

            RETURN NULL;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_payout_transfers_parity_commit
        AFTER INSERT OR UPDATE ON public.payout_transfers
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_payout_reversal_parity_commit();
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_payout_reversal_events_parity_commit
        AFTER INSERT OR UPDATE OR DELETE ON public.payout_reversal_events
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_payout_reversal_parity_commit();
        """
    )

    # T7: SECURITY DEFINER trigger on payout_reversal_funding_restorations updating split_execution_funding_sources.restored_kobo
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_apply_funding_restoration_projection()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog
        AS $$
        DECLARE
            v_drawn BIGINT;
            v_restored BIGINT;
            v_salary_id UUID;
            v_return_id UUID;
        BEGIN
            SELECT amount_drawn_kobo, restored_kobo, salary_payment_id, wallet_salary_return_id
            INTO v_drawn, v_restored, v_salary_id, v_return_id
            FROM public.split_execution_funding_sources
            WHERE id = NEW.split_execution_funding_source_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'FUNDING_SOURCE_NOT_FOUND: %', NEW.split_execution_funding_source_id;
            END IF;

            IF NEW.salary_payment_id IS DISTINCT FROM v_salary_id
               OR NEW.wallet_salary_return_id IS DISTINCT FROM v_return_id THEN
                RAISE EXCEPTION 'RESTORATION_SOURCE_ID_MISMATCH: restoration source IDs do not match funding source';
            END IF;

            IF (v_restored::NUMERIC + NEW.restored_amount_kobo::NUMERIC) > v_drawn::NUMERIC THEN
                RAISE EXCEPTION 'RESTORATION_EXCEEDS_DRAWN: current % + new % > drawn %',
                    v_restored, NEW.restored_amount_kobo, v_drawn;
            END IF;

            UPDATE public.split_execution_funding_sources
            SET restored_kobo = restored_kobo + NEW.restored_amount_kobo
            WHERE id = NEW.split_execution_funding_source_id;

            RETURN NEW;
        END;
        $$;
        """
    )
    op.execute("REVOKE ALL ON FUNCTION public.fn_apply_funding_restoration_projection() FROM PUBLIC, paysplit_app;")
    op.execute(
        """
        CREATE TRIGGER trg_prfr_apply_projection
        AFTER INSERT ON public.payout_reversal_funding_restorations
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_apply_funding_restoration_projection();
        """
    )

    # T8: DEFERRABLE parity check on restorations vs reversal_events and funding_sources.restored_kobo
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_verify_funding_restoration_commit()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SET search_path = pg_catalog
        AS $$
        DECLARE
            v_funding_source_id UUID;
            v_reversal_event_id UUID;
            v_drawn NUMERIC;
            v_restored_proj NUMERIC;
            v_restored_sum NUMERIC;
            v_rev_amount NUMERIC;
            v_rev_restored_sum NUMERIC;
        BEGIN
            IF TG_TABLE_NAME = 'split_execution_funding_sources' THEN
                v_funding_source_id := NEW.id;
                v_reversal_event_id := NULL;
            ELSIF TG_TABLE_NAME = 'payout_reversal_events' THEN
                v_funding_source_id := NULL;
                v_reversal_event_id := NEW.id;
            ELSE
                v_funding_source_id := COALESCE(NEW.split_execution_funding_source_id, OLD.split_execution_funding_source_id);
                v_reversal_event_id := COALESCE(NEW.payout_reversal_event_id, OLD.payout_reversal_event_id);
            END IF;

            IF v_funding_source_id IS NOT NULL THEN
                SELECT amount_drawn_kobo::NUMERIC, restored_kobo::NUMERIC
                INTO v_drawn, v_restored_proj
                FROM public.split_execution_funding_sources
                WHERE id = v_funding_source_id;

                IF FOUND THEN
                    SELECT COALESCE(pg_catalog.sum(restored_amount_kobo::NUMERIC), 0::NUMERIC)
                    INTO v_restored_sum
                    FROM public.payout_reversal_funding_restorations
                    WHERE split_execution_funding_source_id = v_funding_source_id;

                    IF v_restored_proj <> v_restored_sum OR v_restored_proj > v_drawn THEN
                        RAISE EXCEPTION 'FUNDING_RESTORATION_PROJECTION_MISMATCH: source % restored % vs sum % (drawn %)',
                            v_funding_source_id, v_restored_proj, v_restored_sum, v_drawn;
                    END IF;
                END IF;
            END IF;

            IF v_reversal_event_id IS NOT NULL THEN
                SELECT amount_kobo::NUMERIC
                INTO v_rev_amount
                FROM public.payout_reversal_events
                WHERE id = v_reversal_event_id;

                IF FOUND THEN
                    SELECT COALESCE(pg_catalog.sum(restored_amount_kobo::NUMERIC), 0::NUMERIC)
                    INTO v_rev_restored_sum
                    FROM public.payout_reversal_funding_restorations
                    WHERE payout_reversal_event_id = v_reversal_event_id;

                    IF v_rev_amount <> v_rev_restored_sum THEN
                        RAISE EXCEPTION 'REVERSAL_RESTORATION_SUM_MISMATCH: reversal % amount % != restored_sum %',
                            v_reversal_event_id, v_rev_amount, v_rev_restored_sum;
                    END IF;
                END IF;
            END IF;

            RETURN NULL;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_sefs_restoration_parity_commit
        AFTER INSERT OR UPDATE ON public.split_execution_funding_sources
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_funding_restoration_commit();
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_pre_restoration_sum_commit
        AFTER INSERT ON public.payout_reversal_events
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_funding_restoration_commit();
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_prfr_restoration_parity_commit
        AFTER INSERT OR UPDATE OR DELETE ON public.payout_reversal_funding_restorations
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_verify_funding_restoration_commit();
        """
    )

    # =========================================================================
    # 3. Role & Column-Level Privilege Model (paysplit_owner vs paysplit_app)
    # =========================================================================
    op.execute("GRANT USAGE ON SCHEMA public TO paysplit_app;")

    for tbl in MUTABLE_TABLES:
        op.execute(f"REVOKE ALL ON public.{tbl} FROM paysplit_app, PUBLIC;")
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON public.{tbl} TO paysplit_app;")

    for tbl in IMMUTABLE_TABLES:
        op.execute(f"REVOKE ALL ON public.{tbl} FROM paysplit_app, PUBLIC;")
        op.execute(f"GRANT SELECT, INSERT ON public.{tbl} TO paysplit_app;")

    # Derived projection #17: paysplit_app has ZERO UPDATE/DELETE/TRUNCATE privileges
    op.execute("REVOKE ALL ON public.split_execution_funding_sources FROM paysplit_app, PUBLIC;")
    op.execute("GRANT SELECT, INSERT ON public.split_execution_funding_sources TO paysplit_app;")

    # Derived projection #21: paysplit_app has column-scoped UPDATE only (NOT total_reversed_kobo, amount_kobo, etc.)
    op.execute("REVOKE ALL ON public.payout_transfers FROM paysplit_app, PUBLIC;")
    op.execute("GRANT SELECT, INSERT ON public.payout_transfers TO paysplit_app;")
    op.execute(
        "GRANT UPDATE (status, failure_reason, last_reconciled_at, provider_transfer_code, updated_at) "
        "ON public.payout_transfers TO paysplit_app;"
    )


def downgrade() -> None:
    # Drop triggers & functions first so table drops succeed cleanly
    op.execute("DROP TRIGGER IF EXISTS trg_prfr_restoration_parity_commit ON public.payout_reversal_funding_restorations;")
    op.execute("DROP TRIGGER IF EXISTS trg_pre_restoration_sum_commit ON public.payout_reversal_events;")
    op.execute("DROP TRIGGER IF EXISTS trg_sefs_restoration_parity_commit ON public.split_execution_funding_sources;")
    op.execute("DROP FUNCTION IF EXISTS public.fn_verify_funding_restoration_commit();")

    op.execute("DROP TRIGGER IF EXISTS trg_prfr_apply_projection ON public.payout_reversal_funding_restorations;")
    op.execute("DROP FUNCTION IF EXISTS public.fn_apply_funding_restoration_projection();")

    op.execute("DROP TRIGGER IF EXISTS trg_payout_reversal_events_parity_commit ON public.payout_reversal_events;")
    op.execute("DROP TRIGGER IF EXISTS trg_payout_transfers_parity_commit ON public.payout_transfers;")
    op.execute("DROP FUNCTION IF EXISTS public.fn_verify_payout_reversal_parity_commit();")

    op.execute("DROP TRIGGER IF EXISTS trg_payout_reversal_events_apply_projection ON public.payout_reversal_events;")
    op.execute("DROP FUNCTION IF EXISTS public.fn_apply_payout_reversal_projection();")

    op.execute("DROP TRIGGER IF EXISTS trg_collection_refund_events_cap_commit ON public.collection_refund_events;")
    op.execute("DROP FUNCTION IF EXISTS public.fn_verify_collection_refund_cap_commit();")

    op.execute("DROP TRIGGER IF EXISTS trg_ledger_entries_verify_commit ON public.ledger_entries;")
    op.execute("DROP TRIGGER IF EXISTS trg_ledger_journals_verify_commit ON public.ledger_journals;")
    op.execute("DROP FUNCTION IF EXISTS public.fn_verify_ledger_journal_commit();")

    op.execute("DROP TRIGGER IF EXISTS trg_ledger_entries_populate_user_id ON public.ledger_entries;")
    op.execute("DROP FUNCTION IF EXISTS public.fn_ledger_entries_populate_user_id();")

    for tbl in IMMUTABLE_TABLES:
        op.execute(f"DROP TRIGGER IF EXISTS trg_{tbl}_immutable ON public.{tbl};")
    op.execute("DROP FUNCTION IF EXISTS public.fn_prevent_immutable_mutation();")

    for tbl in ALL_TABLES_DROP_ORDER:
        op.drop_table(tbl)
