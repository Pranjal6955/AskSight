from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.core import inference

AskMode = Literal["describe", "read_text", "find_object", "read_label", "custom"]


class AskRequest(BaseModel):
    image_id: str = Field(min_length=1, max_length=100)
    mode: AskMode = "custom"
    question: str | None = Field(default=None, max_length=inference.MAX_QUESTION_CHARS)
    conversation_id: str | None = Field(default=None, min_length=1, max_length=100)

    @field_validator("question")
    @classmethod
    def normalize_question(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None


class AskResponse(BaseModel):
    entry_id: str
    conversation_id: str | None = None
    answer: str
    model_version: str
    created_at: datetime
