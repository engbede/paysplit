"""Strict financial monetary & basis-point primitives (Pydantic v2 + Python int math)."""

from __future__ import annotations

import re
from typing import Annotated, Any

from pydantic import AfterValidator, BeforeValidator, Field, StrictStr

KOBO_DECIMAL_STR_PATTERN = re.compile(r"^(0|[1-9][0-9]*)$")
MAX_SINGLE_MONETARY_KOBO = 922_337_203_685_477
INT64_MAX = (1 << 63) - 1


def _validate_strict_kobo_str(value: Any, *, allow_zero: bool, max_value: int | None) -> str:
    if not isinstance(value, str):
        raise ValueError("Monetary kobo value must be a strict decimal string matching ^(0|[1-9][0-9]*)$")
    if not KOBO_DECIMAL_STR_PATTERN.fullmatch(value):
        raise ValueError("Monetary kobo value must match ^(0|[1-9][0-9]*)$ without signs, whitespace, decimals, or leading zeros")
    parsed = int(value)
    if not allow_zero and parsed <= 0:
        raise ValueError("Monetary kobo value must be strictly positive (> '0')")
    if max_value is not None and parsed > max_value:
        raise ValueError(f"Monetary kobo value exceeds bound {max_value}")
    return value


def _validate_non_negative_kobo(value: Any) -> str:
    return _validate_strict_kobo_str(value, allow_zero=True, max_value=INT64_MAX)


def _validate_positive_kobo(value: Any) -> str:
    return _validate_strict_kobo_str(value, allow_zero=False, max_value=MAX_SINGLE_MONETARY_KOBO)


def _validate_positive_aggregate_kobo(value: Any) -> str:
    return _validate_strict_kobo_str(value, allow_zero=False, max_value=None)


NonNegativeKoboStr = Annotated[
    StrictStr,
    BeforeValidator(_validate_non_negative_kobo),
    AfterValidator(_validate_non_negative_kobo),
]

PositiveBoundedKoboStr = Annotated[
    StrictStr,
    BeforeValidator(_validate_positive_kobo),
    AfterValidator(_validate_positive_kobo),
]

UnboundedNonNegativeKoboStr = Annotated[
    StrictStr,
    BeforeValidator(lambda v: _validate_strict_kobo_str(v, allow_zero=True, max_value=None)),
]

PositiveAggregateKoboStr = Annotated[
    StrictStr,
    BeforeValidator(_validate_positive_aggregate_kobo),
]

BasisPointsInt = Annotated[int, Field(ge=1, le=10000, strict=True)]


def kobo_str_to_int(value: str, *, allow_zero: bool = True, max_value: int | None = None) -> int:
    validated = _validate_strict_kobo_str(value, allow_zero=allow_zero, max_value=max_value)
    return int(validated)


def int_to_kobo_str(value: int) -> str:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("Kobo integer must be a non-negative int")
    return str(value)


def calculate_bps_kobo(base_kobo: int, percentage_bps: int) -> int:
    """Exact floor integer arithmetic: (base_kobo * percentage_bps) // 10000."""
    if isinstance(base_kobo, bool) or not isinstance(base_kobo, int) or base_kobo < 0:
        raise ValueError("base_kobo must be a non-negative integer")
    if isinstance(percentage_bps, bool) or not isinstance(percentage_bps, int) or not (1 <= percentage_bps <= 10000):
        raise ValueError("percentage_bps must be an integer between 1 and 10000")
    return (base_kobo * percentage_bps) // 10000
