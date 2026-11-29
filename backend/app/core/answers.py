"""Normalize and optionally polish model answers before they reach the UI and TTS."""

import logging
import os
import re

import httpx

logger = logging.getLogger("asksight.answers")

REWRITE_SYSTEM_PROMPT = (
    "You polish answers from a visual assistant for blind and low-vision users. "
    "Rewrite the answer as one short paragraph of complete, grammatical spoken "
    "sentences. Keep every fact, number, label and direction exactly as given. "
    "Never add information or change the meaning. If the answer is uncertain, keep "
    "that uncertainty. Output only the rewritten answer: no Markdown, bullets, "
    "headings or preamble."
)
REWRITE_TIMEOUT_SECONDS = 10.0


def normalize_answer(text: str) -> str:
    """Strip Markdown and make the answer read as complete spoken sentences."""
    if not text:
        return ""

    cleaned = text
    cleaned = re.sub(r"(?m)^[ \t]{0,3}#{1,6}[ \t]+", "", cleaned)
    cleaned = re.sub(r"(?m)^[ \t]*[-*•][ \t]+", "", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", cleaned)
    cleaned = re.sub(
        r"(?<![\w])\*\*(\S(?:.*?\S)?)\*\*(?![\w])",
        r"\1",
        cleaned,
        flags=re.DOTALL,
    )
    cleaned = re.sub(
        r"(?<![\w])__(\S(?:.*?\S)?)__(?![\w])",
        r"\1",
        cleaned,
        flags=re.DOTALL,
    )
    cleaned = re.sub(r"(?<!\w)\*(\S[^*\n]*?\S)\*(?!\w)", r"\1", cleaned)
    cleaned = re.sub(r"(?<!\w)_(\S[^_\n]*?\S)_(?!\w)", r"\1", cleaned)
    cleaned = re.sub(r"`([^`\n]+)`", r"\1", cleaned)
    cleaned = cleaned.replace("`", "")
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    cleaned = re.sub(r" *\n *", "\n", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    cleaned = re.sub(
        r"(^|[.!?]\s+)([a-z])",
        lambda match: match.group(1) + match.group(2).upper(),
        cleaned.strip(),
    )
    if cleaned and cleaned[-1] not in ".!?":
        cleaned += "."
    return cleaned


async def rewrite_answer(
    answer: str,
    question: str | None = None,
    transport: httpx.BaseTransport | None = None,
) -> str:
    """Polish an answer via an OpenAI-compatible LLM; keep the original on failure."""
    api_key = os.getenv("OPENROUTER_API_KEY")
    if not api_key:
        return answer

    base_url = os.getenv("ANSWER_WRITER_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")
    model = os.getenv("ANSWER_WRITER_MODEL", "meta-llama/llama-3.3-70b-instruct:free")
    user_prompt = f"Question: {question}\nAnswer: {answer}" if question else f"Answer: {answer}"

    try:
        async with httpx.AsyncClient(
            timeout=REWRITE_TIMEOUT_SECONDS, transport=transport
        ) as client:
            response = await client.post(
                f"{base_url}/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "temperature": 0,
                    "messages": [
                        {"role": "system", "content": REWRITE_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                },
            )
            response.raise_for_status()
            polished = normalize_answer(response.json()["choices"][0]["message"]["content"] or "")
        return polished or answer
    except Exception:
        # The vision answer is usable on its own; never fail the ask over polish.
        logger.warning("answer_rewrite_failed_falling_back", exc_info=True)
        return answer
