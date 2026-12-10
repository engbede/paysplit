"""Real-PostgreSQL integration tests for Alembic migrations, privileges, immutability, and triggers.

Requires an actual reachable PostgreSQL 15+ instance configured via TEST_DATABASE_URL
or DATABASE_URL (owner/superuser connection capable of applying migrations and SET LOCAL ROLE paysplit_app).
Never falls back to SQLite.
"""

from __future__ import annotations

import os
import uuid
from pathlib import Path

import psycopg
from alembic import command
from alembic.config import Config
import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _get_sync_pg_dsn() -> str:
    raw = (
        os.getenv("TEST_DATABASE_URL")
        or os.getenv("DATABASE_OWNER_URL")
        or os.getenv("DATABASE_URL")
        or "postgresql://postgres:postgres@localhost:5432/paysplit_test"
    )
    return (
        raw.replace("postgresql+asyncpg://", "postgresql://")
        .replace("postgresql+psycopg://", "postgresql://")
    )


def _alembic_cfg(dsn: str) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", dsn.replace("postgresql://", "postgresql+psycopg://", 1))
    return cfg


@pytest.fixture(scope="module")
def pg_dsn() -> str:
    dsn = _get_sync_pg_dsn()
    try:
        with psycopg.connect(dsn, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1;")
    except Exception as exc:
        pytest.fail(
            f"Real PostgreSQL instance required for Stage 1 DB verification is unreachable ({dsn}): {exc}"
        )
    return dsn


@pytest.fixture(scope="module")
def migrated_db(pg_dsn: str) -> str:
    cfg = _alembic_cfg(pg_dsn)
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")
    yield pg_dsn
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")


def test_alembic_up_down_up_clean(pg_dsn: str) -> None:
    cfg = _alembic_cfg(pg_dsn)
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")

    with psycopg.connect(pg_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_type = 'BASE TABLE';"
            )
            tables = {row[0] for row in cur.fetchall() if row[0] != "alembic_version"}
            assert len(tables) == 28

            cur.execute("SELECT 1 FROM pg_roles WHERE rolname = 'paysplit_app';")
            assert cur.fetchone() is not None

    command.downgrade(cfg, "base")
    with psycopg.connect(pg_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_type = 'BASE TABLE';"
            )
            tables_after_down = {row[0] for row in cur.fetchall() if row[0] != "alembic_version"}
            assert tables_after_down == set()

    command.upgrade(cfg, "head")


def _seed_base_workflow(cur: psycopg.Cursor) -> dict[str, uuid.UUID]:
    u1 = uuid.uuid4()
    u2 = uuid.uuid4()
    sys_cc = uuid.uuid4()
    sys_ext = uuid.uuid4()
    w1_hold = uuid.uuid4()
    w1_clear = uuid.uuid4()
    w1_transit = uuid.uuid4()
    w2_clear = uuid.uuid4()
    va1 = uuid.uuid4()
    b1 = uuid.uuid4()
    r1 = uuid.uuid4()
    sal1 = uuid.uuid4()
    j_in = uuid.uuid4()
    se1 = uuid.uuid4()
    sefs1 = uuid.uuid4()
    sei1 = uuid.uuid4()
    pt1 = uuid.uuid4()

    cur.execute(
        "INSERT INTO users (id, email, password_hash, first_name, last_name, kyc_status, email_verified) "
        "VALUES (%s, %s, 'hash', 'Ada', 'Okafor', 'APPROVED', true), "
        "       (%s, %s, 'hash', 'Bola', 'Ade', 'APPROVED', true);",
        (u1, f"u1-{u1.hex[:8]}@example.com", u2, f"u2-{u2.hex[:8]}@example.com"),
    )
    cur.execute(
        "INSERT INTO wallets (id, account_scope, user_id, wallet_type, name, balance_kobo) VALUES "
        "(%s, 'SYSTEM', NULL, 'COLLECTION_CLEARING', 'Collection Clearing', -100000), "
        "(%s, 'SYSTEM', NULL, 'EXTERNAL_SETTLEMENT_CONTROL', 'External Settlement', 0), "
        "(%s, 'USER', %s, 'NON_SALARY_HOLD', 'Non-Salary Hold', 0), "
        "(%s, 'USER', %s, 'SALARY_CLEARING', 'Salary Clearing', 50000), "
        "(%s, 'USER', %s, 'PAYOUT_IN_TRANSIT', 'Payout In Transit', 50000), "
        "(%s, 'USER', %s, 'SALARY_CLEARING', 'Salary Clearing U2', 0) "
        "ON CONFLICT DO NOTHING;",
        (sys_cc, sys_ext, w1_hold, u1, w1_clear, u1, w1_transit, u1, w2_clear, u2),
    )
    # Ensure exact system IDs retrieved in case another test seeded SYSTEM wallets
    cur.execute("SELECT id FROM wallets WHERE account_scope = 'SYSTEM' AND wallet_type = 'COLLECTION_CLEARING';")
    sys_cc = cur.fetchone()[0]
    cur.execute("SELECT id FROM wallets WHERE account_scope = 'SYSTEM' AND wallet_type = 'EXTERNAL_SETTLEMENT_CONTROL';")
    sys_ext = cur.fetchone()[0]

    cur.execute(
        "INSERT INTO ledger_journals (id, idempotency_key, event_type, reference_type, reference_id, description) "
        "VALUES (%s, %s, 'CREDIT_CLASSIFIED_AS_SALARY', 'salary_payment', %s, 'Seed inflow');",
        (j_in, f"j-{j_in.hex}", sal1),
    )
    cur.execute(
        "INSERT INTO ledger_entries (id, journal_id, wallet_id, direction, amount_kobo, balance_after_kobo) VALUES "
        "(%s, %s, %s, 'DEBIT', 100000, -100000), "
        "(%s, %s, %s, 'CREDIT', 100000, 100000);",
        (uuid.uuid4(), j_in, sys_cc, uuid.uuid4(), j_in, w1_clear),
    )
    cur.execute(
        "INSERT INTO virtual_accounts (id, user_id, provider, provider_customer_code, provider_account_id, "
        "account_number, bank_name, bank_slug, status) VALUES (%s, %s, 'paystack', 'CUS_1', %s, '9900000001', 'Test Bank', 'test-bank', 'ACTIVE');",
        (va1, u1, f"va-{va1.hex}"),
    )
    cur.execute(
        "INSERT INTO salary_payments (id, user_id, virtual_account_id, provider, provider_reference, "
        "gross_amount_kobo, provider_fee_kobo, net_amount_kobo, unallocated_available_kobo, classification, status, inflow_journal_id) "
        "VALUES (%s, %s, %s, 'paystack', %s, 100000, 0, 100000, 50000, 'CONFIRMED_SALARY', 'CONFIRMED', %s);",
        (sal1, u1, va1, f"ref-{sal1.hex}", j_in),
    )
    cur.execute(
        "INSERT INTO beneficiaries (id, user_id, name, bank_code, bank_name, account_number_encrypted, account_number_hash, "
        "account_number_masked, account_name) VALUES (%s, %s, 'Landlord', '057', 'Zenith', 'v1:enc', %s, '******7890', 'Landlord Name');",
        (b1, u1, f"hash-{b1.hex}"),
    )
    cur.execute(
        "INSERT INTO allocation_rules (id, user_id, name, target_type, target_beneficiary_id, allocation_type, fixed_amount_kobo, priority, status) "
        "VALUES (%s, %s, 'Rent', 'BENEFICIARY', %s, 'FIXED_AMOUNT', 50000, 1, 'ACTIVE');",
        (r1, u1, b1),
    )
    cur.execute(
        "INSERT INTO split_executions (id, user_id, salary_payment_id, execution_mode, idempotency_key, "
        "total_available_before_kobo, total_allocated_kobo, unallocated_remainder_kobo, status) "
        "VALUES (%s, %s, %s, 'AUTOMATIC', %s, 100000, 50000, 50000, 'PENDING');",
        (se1, u1, sal1, f"exec-{se1.hex}"),
    )
    cur.execute(
        "INSERT INTO split_execution_funding_sources (id, user_id, split_execution_id, funding_source_type, "
        "salary_payment_id, amount_drawn_kobo, source_principal_kobo_snapshot) "
        "VALUES (%s, %s, %s, 'SALARY_PAYMENT', %s, 50000, 100000);",
        (sefs1, u1, se1, sal1),
    )
    cur.execute(
        "INSERT INTO split_execution_items (id, user_id, split_execution_id, allocation_rule_id, rule_name_snapshot, "
        "target_type_snapshot, target_beneficiary_id_snapshot, destination_name_snapshot, rule_priority_snapshot, "
        "allocation_type_snapshot, fixed_amount_kobo_snapshot, computed_amount_kobo, status) "
        "VALUES (%s, %s, %s, %s, 'Rent', 'BENEFICIARY', %s, 'Landlord', 1, 'FIXED_AMOUNT', 50000, 50000, 'PENDING');",
        (sei1, u1, se1, r1, b1),
    )
    cur.execute(
        "INSERT INTO payout_transfers (id, user_id, split_execution_id, split_execution_item_id, beneficiary_id, "
        "amount_kobo, idempotency_reference, status) VALUES (%s, %s, %s, %s, %s, 50000, %s, 'SUCCESS');",
        (pt1, u1, se1, sei1, b1, f"pt-{pt1.hex}"),
    )
    return {
        "u1": u1,
        "u2": u2,
        "sys_cc": sys_cc,
        "sys_ext": sys_ext,
        "w1_clear": w1_clear,
        "w1_transit": w1_transit,
        "w2_clear": w2_clear,
        "sal1": sal1,
        "j_in": j_in,
        "se1": se1,
        "sefs1": sefs1,
        "sei1": sei1,
        "pt1": pt1,
    }


def test_paysplit_app_revoke_update_privileges(migrated_db: str) -> None:
    with psycopg.connect(migrated_db) as conn:
        with conn.cursor() as cur:
            ids = _seed_base_workflow(cur)
        conn.commit()

        # 1. Column UPDATE on payout_transfers.total_reversed_kobo must fail for paysplit_app
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE paysplit_app;")
                cur.execute("UPDATE payout_transfers SET total_reversed_kobo = 100 WHERE id = %s;", (ids["pt1"],))
        conn.rollback()

        # 2. Column UPDATE on payout_transfers.amount_kobo must fail for paysplit_app
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE paysplit_app;")
                cur.execute("UPDATE payout_transfers SET amount_kobo = 100 WHERE id = %s;", (ids["pt1"],))
        conn.rollback()

        # 3. Scoped UPDATE on payout_transfers.failure_reason MUST succeed for paysplit_app
        with conn.cursor() as cur:
            cur.execute("SET LOCAL ROLE paysplit_app;")
            cur.execute("UPDATE payout_transfers SET failure_reason = 'ok-check' WHERE id = %s;", (ids["pt1"],))
        conn.rollback()

        # 4. UPDATE on split_execution_funding_sources.restored_kobo must fail for paysplit_app
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE paysplit_app;")
                cur.execute("UPDATE split_execution_funding_sources SET restored_kobo = 100 WHERE id = %s;", (ids["sefs1"],))
        conn.rollback()

        # 5. Direct EXECUTE on SECURITY DEFINER trigger functions must fail for paysplit_app
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE paysplit_app;")
                cur.execute("SELECT public.fn_apply_payout_reversal_projection();")
        conn.rollback()


def test_immutability_triggers_block_update_and_delete(migrated_db: str) -> None:
    with psycopg.connect(migrated_db) as conn:
        with conn.cursor() as cur:
            ids = _seed_base_workflow(cur)
            aud_id = uuid.uuid4()
            cur.execute(
                "INSERT INTO audit_logs (id, actor_type, action, resource_type, resource_id, request_id, details_json) "
                "VALUES (%s, 'SYSTEM', 'SEED', 'test', '1', 'req_1', '{}'::jsonb);",
                (aud_id,),
            )
        conn.commit()

        # Even owner cannot UPDATE or DELETE immutable tables
        for stmt, params in (
            ("UPDATE ledger_journals SET description = 'tamper' WHERE id = %s;", (ids["j_in"],)),
            ("DELETE FROM ledger_journals WHERE id = %s;", (ids["j_in"],)),
            ("UPDATE ledger_entries SET amount_kobo = 1 WHERE journal_id = %s;", (ids["j_in"],)),
            ("DELETE FROM ledger_entries WHERE journal_id = %s;", (ids["j_in"],)),
            ("UPDATE audit_logs SET action = 'tamper' WHERE id = %s;", (aud_id,)),
            ("DELETE FROM audit_logs WHERE id = %s;", (aud_id,)),
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                with conn.cursor() as cur:
                    cur.execute(stmt, params)
            conn.rollback()


def test_deferrable_journal_balance_and_single_user_isolation(migrated_db: str) -> None:
    with psycopg.connect(migrated_db) as conn:
        with conn.cursor() as cur:
            ids = _seed_base_workflow(cur)
        conn.commit()

        # Check BEFORE INSERT populated user_id cleanly (NULL for SYSTEM, u1 for USER)
        with conn.cursor() as cur:
            cur.execute("SELECT wallet_id, user_id FROM ledger_entries WHERE journal_id = %s;", (ids["j_in"],))
            rows = dict(cur.fetchall())
            assert rows[ids["sys_cc"]] is None
            assert rows[ids["w1_clear"]] == ids["u1"]

        # 1. Empty journal (< 2 entries) rejected at COMMIT
        with pytest.raises(psycopg.errors.RaiseException, match="LEDGER_JOURNAL_MIN_ENTRIES"):
            with conn.cursor() as cur:
                j_bad = uuid.uuid4()
                cur.execute(
                    "INSERT INTO ledger_journals (id, idempotency_key, event_type, reference_type, reference_id, description) "
                    "VALUES (%s, %s, 'TEST', 'test', %s, 'empty');",
                    (j_bad, f"bad-{j_bad.hex}", j_bad),
                )
            conn.commit()
        conn.rollback()

        # 2. Unbalanced journal rejected at COMMIT
        with pytest.raises(psycopg.errors.RaiseException, match="LEDGER_JOURNAL_UNBALANCED"):
            with conn.cursor() as cur:
                j_unbal = uuid.uuid4()
                cur.execute(
                    "INSERT INTO ledger_journals (id, idempotency_key, event_type, reference_type, reference_id, description) "
                    "VALUES (%s, %s, 'TEST', 'test', %s, 'unbal');",
                    (j_unbal, f"unbal-{j_unbal.hex}", j_unbal),
                )
                cur.execute(
                    "INSERT INTO ledger_entries (id, journal_id, wallet_id, direction, amount_kobo, balance_after_kobo) VALUES "
                    "(%s, %s, %s, 'DEBIT', 1000, -1000), (%s, %s, %s, 'CREDIT', 999, 999);",
                    (uuid.uuid4(), j_unbal, ids["sys_cc"], uuid.uuid4(), j_unbal, ids["w1_clear"]),
                )
            conn.commit()
        conn.rollback()

        # 3. Cross-user journal (USER_1 + USER_2) rejected at COMMIT
        with pytest.raises(psycopg.errors.RaiseException, match="LEDGER_JOURNAL_CROSS_USER"):
            with conn.cursor() as cur:
                j_cross = uuid.uuid4()
                cur.execute(
                    "INSERT INTO ledger_journals (id, idempotency_key, event_type, reference_type, reference_id, description) "
                    "VALUES (%s, %s, 'TEST', 'test', %s, 'cross');",
                    (j_cross, f"cross-{j_cross.hex}", j_cross),
                )
                cur.execute(
                    "INSERT INTO ledger_entries (id, journal_id, wallet_id, direction, amount_kobo, balance_after_kobo) VALUES "
                    "(%s, %s, %s, 'DEBIT', 1000, 49000), (%s, %s, %s, 'CREDIT', 1000, 1000);",
                    (uuid.uuid4(), j_cross, ids["w1_clear"], uuid.uuid4(), j_cross, ids["w2_clear"]),
                )
            conn.commit()
        conn.rollback()


def test_security_definer_reversal_and_cumulative_refund_caps(migrated_db: str) -> None:
    with psycopg.connect(migrated_db) as conn:
        with conn.cursor() as cur:
            ids = _seed_base_workflow(cur)
        conn.commit()

        # 1. Partial reversal as paysplit_app updates total_reversed_kobo & restored_kobo via SECURITY DEFINER triggers
        with conn.cursor() as cur:
            cur.execute("SET LOCAL ROLE paysplit_app;")
            j_rev = uuid.uuid4()
            pre_id = uuid.uuid4()
            cur.execute(
                "INSERT INTO ledger_journals (id, idempotency_key, event_type, reference_type, reference_id, description) "
                "VALUES (%s, %s, 'PAYOUT_REVERSED', 'payout_transfer', %s, 'Partial rev');",
                (j_rev, f"rev-{j_rev.hex}", ids["pt1"]),
            )
            cur.execute(
                "INSERT INTO ledger_entries (id, journal_id, wallet_id, direction, amount_kobo, balance_after_kobo) VALUES "
                "(%s, %s, %s, 'DEBIT', 20000, -20000), (%s, %s, %s, 'CREDIT', 20000, 70000);",
                (uuid.uuid4(), j_rev, ids["sys_ext"], uuid.uuid4(), j_rev, ids["w1_clear"]),
            )
            cur.execute(
                "INSERT INTO payout_reversal_events (id, user_id, payout_transfer_id, split_execution_item_id, "
                "split_execution_id, reversal_type, journal_id, provider_reversal_reference, amount_kobo, is_full_reversal, reason) "
                "VALUES (%s, %s, %s, %s, %s, 'PARTIAL_REVERSAL', %s, %s, 20000, false, 'partial test');",
                (pre_id, ids["u1"], ids["pt1"], ids["sei1"], ids["se1"], j_rev, f"pr-{pre_id.hex}"),
            )
            cur.execute(
                "INSERT INTO payout_reversal_funding_restorations (id, user_id, payout_reversal_event_id, split_execution_id, "
                "split_execution_funding_source_id, funding_source_type, salary_payment_id, restored_amount_kobo) "
                "VALUES (%s, %s, %s, %s, %s, 'SALARY_PAYMENT', %s, 20000);",
                (uuid.uuid4(), ids["u1"], pre_id, ids["se1"], ids["sefs1"], ids["sal1"]),
            )
        conn.commit()

        with conn.cursor() as cur:
            cur.execute("SELECT total_reversed_kobo FROM payout_transfers WHERE id = %s;", (ids["pt1"],))
            assert cur.fetchone()[0] == 20000
            cur.execute("SELECT restored_kobo FROM split_execution_funding_sources WHERE id = %s;", (ids["sefs1"],))
            assert cur.fetchone()[0] == 20000

        # 2. Cumulative collection_refund_events exceeding net_amount_kobo (100000) fails at COMMIT
        with pytest.raises(psycopg.errors.RaiseException, match="COLLECTION_REFUND_CAP_EXCEEDED"):
            with conn.cursor() as cur:
                j_ref1 = uuid.uuid4()
                cur.execute(
                    "INSERT INTO ledger_journals (id, idempotency_key, event_type, reference_type, reference_id, description) "
                    "VALUES (%s, %s, 'COLLECTION_REFUND', 'salary_payment', %s, 'Ref1');",
                    (j_ref1, f"ref1-{j_ref1.hex}", ids["sal1"]),
                )
                cur.execute(
                    "INSERT INTO ledger_entries (id, journal_id, wallet_id, direction, amount_kobo, balance_after_kobo) VALUES "
                    "(%s, %s, %s, 'DEBIT', 60000, 0), (%s, %s, %s, 'CREDIT', 60000, -40000);",
                    (uuid.uuid4(), j_ref1, ids["w1_clear"], uuid.uuid4(), j_ref1, ids["sys_cc"]),
                )
                cur.execute(
                    "INSERT INTO collection_refund_events (id, user_id, salary_payment_id, provider, provider_dispute_reference, "
                    "provider_refund_reference, gross_refund_kobo, recovered_from_user_kobo, shortfall_suspense_kobo, "
                    "source_account_type, journal_id, reason) "
                    "VALUES (%s, %s, %s, 'paystack', 'DISP_1', 'REF_1', 60000, 60000, 0, 'SALARY_CLEARING', %s, 'partial 1');",
                    (uuid.uuid4(), ids["u1"], ids["sal1"], j_ref1),
                )
                j_ref2 = uuid.uuid4()
                cur.execute(
                    "INSERT INTO ledger_journals (id, idempotency_key, event_type, reference_type, reference_id, description) "
                    "VALUES (%s, %s, 'COLLECTION_REFUND', 'salary_payment', %s, 'Ref2');",
                    (j_ref2, f"ref2-{j_ref2.hex}", ids["sal1"]),
                )
                cur.execute(
                    "INSERT INTO ledger_entries (id, journal_id, wallet_id, direction, amount_kobo, balance_after_kobo) VALUES "
                    "(%s, %s, %s, 'DEBIT', 50000, 0), (%s, %s, %s, 'CREDIT', 50000, 10000);",
                    (uuid.uuid4(), j_ref2, ids["w1_clear"], uuid.uuid4(), j_ref2, ids["sys_cc"]),
                )
                cur.execute(
                    "INSERT INTO collection_refund_events (id, user_id, salary_payment_id, provider, provider_dispute_reference, "
                    "provider_refund_reference, gross_refund_kobo, recovered_from_user_kobo, shortfall_suspense_kobo, "
                    "source_account_type, journal_id, reason) "
                    "VALUES (%s, %s, %s, 'paystack', 'DISP_1', 'REF_2', 50000, 50000, 0, 'SALARY_CLEARING', %s, 'overflow 2');",
                    (uuid.uuid4(), ids["u1"], ids["sal1"], j_ref2),
                )
            conn.commit()
        conn.rollback()
