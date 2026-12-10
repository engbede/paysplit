"""Double-entry financial ledger sole-writer service (LEDGER module)."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from fastapi import status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.types import INT64_MAX
from app.models.destinations import Wallet
from app.models.financials import LedgerEntry, LedgerJournal

SYSTEM_WALLET_DEFS = (
    ("COLLECTION_CLEARING", "System Collection Clearing"),
    ("EXTERNAL_SETTLEMENT_CONTROL", "External Settlement Control"),
    ("PROVIDER_FEE_WITHHELD", "Provider Fee Withheld"),
    ("PROVIDER_FEE_EXPENSE", "Provider Fee Expense"),
    ("PAYSPLIT_FEE_REVENUE", "PaySplit Fee Revenue"),
    ("RECONCILIATION_SUSPENSE", "Reconciliation Suspense"),
    ("PROVIDER_RECEIVABLE", "Provider Receivable"),
    ("PLATFORM_LOSS_WRITEOFF", "Platform Loss Writeoff"),
)


@dataclass(frozen=True)
class JournalLineSpec:
    wallet: Wallet
    direction: str  # DEBIT | CREDIT
    amount_kobo: int


async def ensure_system_wallets_exist(db: AsyncSession) -> dict[str, Wallet]:
    """Idempotently ensure all 8 SYSTEM control accounts exist in wallets."""
    for w_type, w_name in SYSTEM_WALLET_DEFS:
        stmt = (
            pg_insert(Wallet)
            .values(
                id=uuid.uuid4(),
                account_scope="SYSTEM",
                user_id=None,
                wallet_type=w_type,
                name=w_name,
                currency="NGN",
                balance_kobo=0,
            )
            .on_conflict_do_nothing()
        )
        await db.execute(stmt)
    rows = (await db.execute(select(Wallet).where(Wallet.account_scope == "SYSTEM"))).scalars().all()
    return {w.wallet_type: w for w in rows}


async def load_user_control_wallets(db: AsyncSession, user_id: uuid.UUID) -> dict[str, Wallet]:
    rows = (
        await db.execute(
            select(Wallet).where(
                Wallet.user_id == user_id,
                Wallet.account_scope == "USER",
                Wallet.wallet_type.in_(("SALARY_CLEARING", "PAYOUT_IN_TRANSIT", "NON_SALARY_HOLD")),
                Wallet.deleted_at.is_(None),
            )
        )
    ).scalars().all()
    return {w.wallet_type: w for w in rows}


async def post_balanced_journal(
    db: AsyncSession,
    *,
    idempotency_key: str,
    event_type: str,
    reference_type: str,
    reference_id: uuid.UUID,
    description: str,
    lines: list[JournalLineSpec],
) -> LedgerJournal:
    """Sole writer of ledger_journals, ledger_entries, and wallets.balance_kobo.

    Callers MUST already hold canonical 0..12 FOR UPDATE locks on all target wallets in id ASC order.
    """
    if len(lines) < 2:
        raise ValueError("Ledger journal must contain at least 2 entries.")

    credit_total = 0
    debit_total = 0
    distinct_user_ids: set[uuid.UUID] = set()
    for line in lines:
        if line.amount_kobo <= 0:
            raise ValueError("Ledger entry amount_kobo must be > 0.")
        if line.direction == "CREDIT":
            credit_total += line.amount_kobo
        elif line.direction == "DEBIT":
            debit_total += line.amount_kobo
        else:
            raise ValueError(f"Invalid ledger direction: {line.direction}")
        if line.wallet.user_id is not None:
            distinct_user_ids.add(line.wallet.user_id)

    if credit_total != debit_total:
        raise ValueError(f"Unbalanced journal ({credit_total} CR != {debit_total} DR).")
    if len(distinct_user_ids) > 1:
        raise ValueError("Cross-user ledger posting is strictly forbidden.")

    journal = LedgerJournal(
        id=uuid.uuid4(),
        idempotency_key=idempotency_key,
        event_type=event_type,
        reference_type=reference_type,
        reference_id=reference_id,
        description=description,
    )
    db.add(journal)
    await db.flush()

    for line in lines:
        delta = line.amount_kobo if line.direction == "CREDIT" else -line.amount_kobo
        new_balance = int(line.wallet.balance_kobo) + delta
        if new_balance > INT64_MAX or new_balance < -INT64_MAX:
            raise ApiError(
                status_code=status.HTTP_409_CONFLICT,
                code="STATE_CONFLICT",
                message="Wallet balance would exceed 64-bit integer bounds.",
            )
        if line.wallet.account_scope == "USER" and new_balance < 0:
            raise ApiError(
                status_code=status.HTTP_409_CONFLICT,
                code="INSUFFICIENT_FUNDS",
                message=f"Insufficient balance in wallet '{line.wallet.name}'.",
            )
        line.wallet.balance_kobo = new_balance
        db.add(
            LedgerEntry(
                id=uuid.uuid4(),
                journal_id=journal.id,
                wallet_id=line.wallet.id,
                user_id=line.wallet.user_id,
                direction=line.direction,
                amount_kobo=line.amount_kobo,
                balance_after_kobo=new_balance,
            )
        )

    await db.flush()
    return journal
