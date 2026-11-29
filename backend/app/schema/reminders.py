"""Pydantic schemas for reminders and to-do items."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

ReminderStatus = Literal["open", "completed", "cancelled"]
ReminderSource = Literal["manual", "voice", "assistant"]
ReminderIntent = Literal[
    "create_reminder",
    "create_todo",
    "list_reminders",
    "complete_reminder",
    "delete_reminder",
    "unknown",
]


class ReminderParseRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)
    timezone: str | None = Field(default=None, max_length=64)


class ReminderDraft(BaseModel):
    title: str
    notes: str | None = None
    due_at: datetime | None = None
    timezone: str | None = None
    needs_confirmation: bool = True
    target_query: str | None = None


class ReminderParseResponse(BaseModel):
    intent: ReminderIntent
    draft: ReminderDraft | None = None
    confirmation_text: str
    clarification_question: str | None = None


class ReminderCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    notes: str | None = Field(default=None, max_length=1000)
    due_at: datetime | None = None
    timezone: str | None = Field(default=None, max_length=64)
    source: ReminderSource = "manual"


class ReminderUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    notes: str | None = Field(default=None, max_length=1000)
    due_at: datetime | None = None
    timezone: str | None = Field(default=None, max_length=64)
    status: ReminderStatus | None = None


class ReminderOut(BaseModel):
    id: str
    title: str
    notes: str | None
    due_at: datetime | None
    timezone: str | None
    status: ReminderStatus
    source: ReminderSource
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None


class ReminderListResponse(BaseModel):
    items: list[ReminderOut]
    next_cursor: str | None
    has_more: bool
