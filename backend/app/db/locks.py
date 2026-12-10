"""Canonical 12-table ascending global financial lock hierarchy (ADR-008)."""

from __future__ import annotations

import uuid
from enum import IntEnum
from typing import Iterable, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession


class LockRank(IntEnum):
    WEBHOOK_EVENTS = 0
    USERS = 1
    VIRTUAL_ACCOUNTS = 2
    SALARY_PAYMENTS = 3
    WALLET_SALARY_RETURNS = 4
    ALLOCATION_RULES = 5
    BENEFICIARIES = 6
    SPLIT_EXECUTIONS = 7
    SPLIT_EXECUTION_ITEMS = 8
    SPLIT_EXECUTION_FUNDING_SOURCES = 9
    PAYOUT_TRANSFERS = 10
    RECONCILIATION_CONFLICTS = 11
    WALLETS = 12


async def lock_rows_for_update(
    db: AsyncSession,
    model: type,
    ids: Iterable[uuid.UUID],
) -> list:
    """Lock target rows in deterministic ascending UUID order via SELECT ... FOR UPDATE."""
    unique_ids = sorted({uuid.UUID(str(i)) for i in ids})
    if not unique_ids:
        return []
    stmt = (
        select(model)
        .where(model.id.in_(unique_ids))
        .order_by(model.id.asc())
        .with_for_update()
    )
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def lock_user_wallets_for_update(
    db: AsyncSession,
    wallet_model: type,
    wallet_ids: Sequence[uuid.UUID],
) -> list:
    """Alias enforcing ascending wallet.id lock order for LockRank.WALLETS (rank 12)."""
    return await lock_rows_for_update(db, wallet_model, wallet_ids)
