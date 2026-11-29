"""Reminder and to-do routes."""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from prisma.models import Reminder, User

from app.core.dependencies import get_current_user
from app.core.reminders_agent import parse_reminder_with_llm
from app.db import db
from app.schema.reminders import (
    ReminderCreateRequest,
    ReminderListResponse,
    ReminderOut,
    ReminderParseRequest,
    ReminderParseResponse,
    ReminderStatus,
    ReminderUpdateRequest,
)

router = APIRouter(prefix="/reminders", tags=["reminders"])


def _to_out(row: Reminder) -> ReminderOut:
    return ReminderOut(
        id=row.id,
        title=row.title,
        notes=row.notes,
        due_at=row.dueAt,
        timezone=row.timezone,
        status=row.status,  # type: ignore[arg-type]
        source=row.source,  # type: ignore[arg-type]
        created_at=row.createdAt,
        updated_at=row.updatedAt,
        completed_at=row.completedAt,
    )


@router.post("/parse", response_model=ReminderParseResponse)
async def parse_reminder(
    body: ReminderParseRequest,
    _: User = Depends(get_current_user),
) -> ReminderParseResponse:
    """Parse natural language into a reminder/to-do draft without saving."""
    return await parse_reminder_with_llm(text=body.text, timezone=body.timezone)


@router.post("", response_model=ReminderOut, status_code=status.HTTP_201_CREATED)
async def create_reminder(
    body: ReminderCreateRequest,
    user: User = Depends(get_current_user),
) -> ReminderOut:
    """Create a reminder or to-do item after confirmation."""
    title = body.title.strip()
    if not title:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Title cannot be empty.",
        )
    row = await db.reminder.create(
        data={
            "ownerId": user.id,
            "title": title,
            "notes": body.notes.strip() if body.notes else None,
            "dueAt": body.due_at,
            "timezone": body.timezone,
            "status": "open",
            "source": body.source,
        }
    )
    return _to_out(row)


@router.get("", response_model=ReminderListResponse)
async def list_reminders(
    status_filter: ReminderStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=20, ge=1, le=100),
    cursor: str | None = Query(default=None),
    user: User = Depends(get_current_user),
) -> ReminderListResponse:
    """List the current user's reminders and to-dos, newest first."""
    where: dict = {"ownerId": user.id}
    if status_filter is not None:
        where["status"] = status_filter

    query_kwargs: dict = {
        "where": where,
        "order": [{"createdAt": "desc"}, {"id": "desc"}],
        "take": limit + 1,
    }
    if cursor:
        query_kwargs["cursor"] = {"id": cursor}
        query_kwargs["skip"] = 1

    rows = await db.reminder.find_many(**query_kwargs)
    has_more = len(rows) > limit
    page = rows[:limit]
    next_cursor = page[-1].id if has_more and page else None

    return ReminderListResponse(
        items=[_to_out(r) for r in page],
        next_cursor=next_cursor,
        has_more=has_more,
    )


@router.patch("/{reminder_id}", response_model=ReminderOut)
async def update_reminder(
    reminder_id: str,
    body: ReminderUpdateRequest,
    user: User = Depends(get_current_user),
) -> ReminderOut:
    """Update a reminder's title, notes, due time, or status."""
    existing = await db.reminder.find_first(
        where={"id": reminder_id, "ownerId": user.id}
    )
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reminder not found.",
        )

    data: dict = {}
    if body.title is not None:
        cleaned = body.title.strip()
        if not cleaned:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Title cannot be empty.",
            )
        data["title"] = cleaned
    if body.notes is not None:
        data["notes"] = body.notes.strip() or None
    if body.due_at is not None:
        data["dueAt"] = body.due_at
    if body.timezone is not None:
        data["timezone"] = body.timezone
    if body.status is not None:
        data["status"] = body.status
        if body.status == "completed" and existing.completedAt is None:
            data["completedAt"] = datetime.now(UTC)
        elif body.status == "open":
            data["completedAt"] = None

    if not data:
        return _to_out(existing)

    updated = await db.reminder.update(where={"id": reminder_id}, data=data)
    assert updated is not None
    return _to_out(updated)


@router.delete("/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_reminder(
    reminder_id: str,
    user: User = Depends(get_current_user),
) -> None:
    """Delete a reminder owned by the current user."""
    existing = await db.reminder.find_first(
        where={"id": reminder_id, "ownerId": user.id}
    )
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reminder not found.",
        )
    await db.reminder.delete(where={"id": reminder_id})
