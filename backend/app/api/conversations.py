"""Conversation list, detail, and deletion routes."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from prisma.models import User

from app.core.dependencies import get_current_user
from app.db import db
from app.schema.conversations import (
    ConversationDetailResponse,
    ConversationListResponse,
    ConversationSummary,
    MessageOut,
)

router = APIRouter(prefix="/conversations", tags=["conversations"])


@router.get("", response_model=ConversationListResponse)
async def list_conversations(
    limit: int = Query(default=20, ge=1, le=100),
    cursor: str | None = Query(default=None),
    user: User = Depends(get_current_user),
) -> ConversationListResponse:
    """List the current user's conversations, newest first."""
    query_kwargs: dict = {
        "where": {"ownerId": user.id},
        "order": [{"updatedAt": "desc"}, {"id": "desc"}],
        "take": limit + 1,
    }
    if cursor:
        query_kwargs["cursor"] = {"id": cursor}
        query_kwargs["skip"] = 1

    rows = await db.conversation.find_many(**query_kwargs)
    has_more = len(rows) > limit
    page = rows[:limit]
    next_cursor = page[-1].id if has_more and page else None

    items: list[ConversationSummary] = []
    for conv in page:
        msgs = await db.message.find_many(where={"conversationId": conv.id})
        last_at = max((m.createdAt for m in msgs), default=conv.updatedAt)
        items.append(
            ConversationSummary(
                id=conv.id,
                image_id=conv.imageId,
                image_url=f"/images/{conv.imageId}",
                title=conv.title,
                last_message_at=last_at,
                message_count=len(msgs),
            )
        )

    return ConversationListResponse(
        items=items,
        next_cursor=next_cursor,
        has_more=has_more,
    )


@router.get("/{conversation_id}", response_model=ConversationDetailResponse)
async def get_conversation(
    conversation_id: str,
    user: User = Depends(get_current_user),
) -> ConversationDetailResponse:
    """Return conversation metadata and ordered messages."""
    conv = await db.conversation.find_first(where={"id": conversation_id, "ownerId": user.id})
    if conv is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found.",
        )
    msgs = await db.message.find_many(
        where={"conversationId": conv.id},
        order=[{"createdAt": "asc"}, {"id": "asc"}],
    )
    return ConversationDetailResponse(
        id=conv.id,
        image_id=conv.imageId,
        image_url=f"/images/{conv.imageId}",
        title=conv.title,
        created_at=conv.createdAt,
        updated_at=conv.updatedAt,
        messages=[
            MessageOut(
                id=m.id,
                role=m.role,  # type: ignore[arg-type]
                content=m.content,
                model_version=m.modelVersion,
                created_at=m.createdAt,
            )
            for m in msgs
        ],
    )


@router.delete("/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: str,
    user: User = Depends(get_current_user),
) -> None:
    """Delete a conversation, its messages and its first-question history row; image remains."""
    conv = await db.conversation.find_first(where={"id": conversation_id, "ownerId": user.id})
    if conv is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found.",
        )
    # The first user message is also saved as a HistoryEntry when the chat starts.
    first_message = await db.message.find_many(
        where={"conversationId": conversation_id, "role": "user"},
        order=[{"createdAt": "asc"}],
        take=1,
    )
    if first_message:
        await db.historyentry.delete_many(
            where={
                "ownerId": user.id,
                "imageId": conv.imageId,
                "question": first_message[0].content,
            }
        )
    await db.conversation.delete(where={"id": conversation_id})
