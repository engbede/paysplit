"""Standard pagination and UTC timestamp formatting helpers."""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field


class PaginationMeta(BaseModel):
    page: int = Field(ge=1)
    page_size: int = Field(ge=1, le=100)
    total_items: int = Field(ge=0)
    total_pages: int = Field(ge=0)


def build_pagination_meta(*, page: int, page_size: int, total_items: int) -> dict[str, int]:
    total_pages = math.ceil(total_items / page_size) if total_items > 0 else 0
    return {
        "page": page,
        "page_size": page_size,
        "total_items": total_items,
        "total_pages": total_pages,
    }


def paginated_payload(*, items: list[Any], page: int, page_size: int, total_items: int) -> dict[str, Any]:
    return {
        "items": items,
        "pagination": build_pagination_meta(page=page, page_size=page_size, total_items=total_items),
    }


def iso_utc(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
