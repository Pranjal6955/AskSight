"""Pydantic schemas for multi-turn conversations."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class ConversationSummary(BaseModel):
    id: str
    image_id: str
    image_url: str
    title: str | None
    last_message_at: datetime
    message_count: int


class ConversationListResponse(BaseModel):
    items: list[ConversationSummary]
    next_cursor: str | None
    has_more: bool


class MessageOut(BaseModel):
    id: str
    role: Literal["user", "assistant"]
    content: str
    model_version: str | None
    created_at: datetime


class ConversationDetailResponse(BaseModel):
    id: str
    image_id: str
    image_url: str
    title: str | None
    created_at: datetime
    updated_at: datetime
    messages: list[MessageOut]
