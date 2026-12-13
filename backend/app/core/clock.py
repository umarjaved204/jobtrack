"""The clock the timeline is written with, and a way to backdate it for seeding.

A ContextVar, not a module global: demo accounts are seeded inside a live server, where
other requests run at the same time in other threads. Each request (and thread) has its own
context, so one being backdated never changes the time another one records.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime


class ManualClock:
    """Stands still until `at` is moved."""

    def __init__(self, at: datetime) -> None:
        self.at = at


_override: ContextVar[ManualClock | None] = ContextVar("clock_override", default=None)


def now() -> datetime:
    manual = _override.get()
    return manual.at if manual is not None else datetime.now(UTC)


@contextmanager
def use_clock(manual: ManualClock) -> Iterator[ManualClock]:
    """`now()` reads `manual` inside the block, in this request or thread only."""
    token = _override.set(manual)
    try:
        yield manual
    finally:
        _override.reset(token)
