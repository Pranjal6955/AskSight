"""POST /ask — answer a natural-language question about an owned image."""

import asyncio
import logging
import os
import time

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse

from app.api.images import GONE, owned_image
from app.core import images as image_checks
from app.core.answers import normalize_answer, rewrite_answer
from app.core.dependencies import get_current_user
from app.core.inference import InferenceUnavailable, get_inference_service
from app.core.middleware import get_request_id
from app.core.prompts import history_question, prompt_for
from app.core.rate_limit import per_user
from app.core.storage import get_storage
from app.db import db
from app.schema.ask import AskRequest, AskResponse

logger = logging.getLogger("asksight.api")

router = APIRouter(prefix="/ask", tags=["Ask"])

# Ask holds the whole request slot — covers model load plus inference.
# Override with ASK_TIMEOUT_SECONDS env var (e.g. 120 on CPU, 30 on GPU).
ASK_TIMEOUT_SECONDS = float(os.getenv("ASK_TIMEOUT_SECONDS", "90"))
MODEL_UNAVAILABLE = "The model is unavailable right now. Please try again later."
ASK_TOO_SLOW = "The model took too long to answer. Please try again."
NOT_SAVED = "The answer could not be saved to history."


@router.post(
    "",
    response_model=AskResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(per_user)],
)
async def ask(payload: AskRequest, current_user=Depends(get_current_user)):
    """Answer a question about an image and append the exchange to history."""
    record = await owned_image(payload.image_id, current_user.id)

    try:
        prompt = prompt_for(payload.mode, payload.question)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    started = time.perf_counter()
    data = get_storage().read(record.storageKey)
    if data is None:
        # The row outlived its bytes; say so and let the user re-upload.
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=GONE)
    try:
        image, _, _, _ = image_checks.decode_image(data)
    except ValueError:
        # Stored bytes that no longer decode are just as gone as missing ones.
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=GONE) from None
    decode_ms = round((time.perf_counter() - started) * 1000, 1)

    # Give camera guidance before loading or calling the model. The client
    # speaks this message; no history entry is written for a rejected frame.
    guidance = image_checks.quality_guidance(image)
    if guidance is not None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=guidance)

    conversation = None
    if payload.conversation_id is not None:
        conversation = await db.conversation.find_first(
            where={
                "id": payload.conversation_id,
                "ownerId": current_user.id,
                "imageId": record.id,
            }
        )
        if conversation is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Conversation not found.",
            )
        recent = await db.message.find_many(
            where={"conversationId": conversation.id},
            order=[{"createdAt": "desc"}],
            take=6,
        )
        if recent:
            lines = [
                f"{'User' if m.role == 'user' else 'Assistant'}: {m.content}"
                for m in reversed(recent)
            ]
            while len(lines) > 1 and sum(len(line) + 1 for line in lines) > 1500:
                lines.pop(0)
            prompt = (
                f"Previous conversation:\n{'\n'.join(lines)}\n\nCurrent question: {prompt or ''}"
            )

    try:
        service = await asyncio.to_thread(get_inference_service)
    except RuntimeError as exc:
        # Model backend misconfigured or unloadable — infrastructure, not input.
        # Log the technical cause; the caller gets the contract sentence.
        logger.error("inference_unavailable request_id=%s error=%s", get_request_id(), exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=MODEL_UNAVAILABLE,
        ) from exc

    try:
        # shortcut: cancelling only stops *waiting*; a native call stuck inside
        # the worker thread still runs to completion before 504 is sent.
        answer = await asyncio.wait_for(
            asyncio.to_thread(service.answer, image, prompt),
            timeout=ASK_TIMEOUT_SECONDS,
        )
    except TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT, detail=ASK_TOO_SLOW
        ) from exc
    except InferenceUnavailable as exc:
        logger.error("inference_failed request_id=%s error=%s", get_request_id(), exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=MODEL_UNAVAILABLE
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    inference_ms = round((time.perf_counter() - started) * 1000, 1)
    answer = normalize_answer(await rewrite_answer(answer, payload.question))

    model_version = service.model_version
    persist_started = time.perf_counter()
    user_q = history_question(payload.mode, payload.question)
    is_followup = payload.conversation_id is not None
    try:
        # Follow-ups live only in their conversation; history shows one row
        # per chat, not every turn inside it.
        entry = None
        if not is_followup:
            entry = await db.historyentry.create(
                data={
                    "ownerId": current_user.id,
                    "imageId": record.id,
                    # Keep fixed modes legible in history despite the required
                    # question column in the database.
                    "question": user_q,
                    "answer": answer,
                    "modelVersion": model_version,
                }
            )
        if conversation is None:
            conversation = await db.conversation.create(
                data={
                    "ownerId": current_user.id,
                    "imageId": record.id,
                    "title": user_q[:120],
                }
            )
        await db.message.create(
            data={
                "conversationId": conversation.id,
                "ownerId": current_user.id,
                "role": "user",
                "content": user_q,
            }
        )
        assistant_message = await db.message.create(
            data={
                "conversationId": conversation.id,
                "ownerId": current_user.id,
                "role": "assistant",
                "content": answer,
                "modelVersion": model_version,
            }
        )
    except Exception:
        # The answer was produced; failed persistence is logged and the caller
        # is told plainly instead of getting an empty page later.
        logger.error(
            "history_persist_failed request_id=%s image_id=%s",
            get_request_id(),
            record.id,
            exc_info=True,
        )
        # Keep the usable inference result available to the caller. The answer
        # was produced successfully; only history persistence failed.
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "detail": NOT_SAVED,
                "answer": answer,
                "model_version": model_version,
            },
        )
    persist_ms = round((time.perf_counter() - persist_started) * 1000, 1)

    # Phase timings only — no question or answer text ever reaches the logs.
    logger.info(
        "ask_timings request_id=%s image_id=%s decode_ms=%s inference_ms=%s"
        " persist_ms=%s total_ms=%s",
        get_request_id(),
        record.id,
        decode_ms,
        inference_ms,
        persist_ms,
        round((time.perf_counter() - started) * 1000, 1),
    )

    return AskResponse(
        entry_id=entry.id if entry else assistant_message.id,
        conversation_id=conversation.id if conversation else None,
        answer=answer,
        model_version=model_version,
        created_at=entry.createdAt if entry else assistant_message.createdAt,
    )
