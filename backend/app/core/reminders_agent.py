"""Reminder and to-do intent parser with optional OpenAI-compatible LLM (e.g. Grok/xAI)."""

import json
import logging
import os
import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from app.schema.reminders import ReminderDraft, ReminderParseResponse

logger = logging.getLogger("asksight.reminders_agent")

_LIST_PATTERN = re.compile(
    r"^\s*(?:what\s+are\s+my\s+|show\s+(?:me\s+)?(?:my\s+)?|list\s+(?:my\s+)?)"
    r"(?:reminders?|to-?dos?|tasks?|shopping\s+list)\b",
    re.IGNORECASE,
)

_COMPLETE_PATTERN = re.compile(
    r"^\s*(?:mark|complete|finish|done\s+with|check\s+off)\s+(.+?)"
    r"(?:\s+(?:reminder|to-?do|task))?(?:\s+as\s+(?:done|complete|completed))?\s*[.!?]*$",
    re.IGNORECASE,
)

_DELETE_PATTERN = re.compile(
    r"^\s*(?:delete|remove|cancel)\s+(?:the\s+)?(.+?)"
    r"(?:\s+(?:reminder|to-?do|task))?(?:\s+from\s+my\s+(?:list|reminders))?\s*[.!?]*$",
    re.IGNORECASE,
)

_REMIND_PREFIX = re.compile(
    r"^\s*(?:remind\s+me\s+(?:to\s+)?|set\s+(?:a\s+)?reminder\s+(?:to\s+|for\s+)?)",
    re.IGNORECASE,
)

_TODO_PREFIX = re.compile(
    r"^\s*(?:add\s+|create\s+(?:a\s+)?(?:to-?do|task)\s*(?::|\s+to)?\s*|to-?do\s*:\s*)",
    re.IGNORECASE,
)

_SHOPPING_SUFFIX = re.compile(
    r"\s+to\s+(?:my\s+)?(?:shopping|to-?do|task)\s+list\s*$",
    re.IGNORECASE,
)

_IN_DURATION_PATTERN = re.compile(
    r"\bin\s+(\d+)\s+(minute|minutes|min|mins|hour|hours|hr|hrs)\b",
    re.IGNORECASE,
)

_AT_TIME_PATTERN = re.compile(
    r"\b(?:(today|tomorrow)\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b",
    re.IGNORECASE,
)

_AT_24H_PATTERN = re.compile(
    r"\b(?:(today|tomorrow)\s+)?at\s+(\d{1,2}):(\d{2})\b",
    re.IGNORECASE,
)

_AMBIGUOUS_TIME_PATTERN = re.compile(
    r"\b(tomorrow\s+morning|tomorrow\s+afternoon|tomorrow\s+evening|tonight|this\s+evening|later)\b",
    re.IGNORECASE,
)


def _resolve_tz(tz_name: str | None) -> tuple[ZoneInfo, str]:
    if tz_name:
        try:
            return ZoneInfo(tz_name), tz_name
        except ZoneInfoNotFoundError:
            pass
    return ZoneInfo("UTC"), "UTC"


def _clean_title(raw: str) -> str:
    cleaned = re.sub(r"\s+", " ", raw).strip(" .!?,:-")
    if not cleaned:
        return ""
    return cleaned[0].upper() + cleaned[1:]


def _format_due_human(due_at: datetime, now: datetime) -> str:
    day_label = "today"
    if due_at.date() == (now + timedelta(days=1)).date():
        day_label = "tomorrow"
    elif due_at.date() != now.date():
        day_label = due_at.strftime("%b %d")
    time_label = due_at.strftime("%I:%M %p").lstrip("0")
    return f"{day_label} at {time_label}"


def _extract_due_at(
    text: str, now: datetime
) -> tuple[datetime | None, str, str | None]:
    """Return (due_at, remaining_text, clarification_question)."""
    m_dur = _IN_DURATION_PATTERN.search(text)
    if m_dur:
        amount = int(m_dur.group(1))
        unit = m_dur.group(2).lower()
        delta = timedelta(minutes=amount) if unit.startswith("min") else timedelta(hours=amount)
        remaining = (text[: m_dur.start()] + text[m_dur.end() :]).strip()
        return now + delta, remaining, None

    m_ampm = _AT_TIME_PATTERN.search(text)
    if m_ampm:
        day_word = (m_ampm.group(1) or "").lower()
        hour = int(m_ampm.group(2))
        minute = int(m_ampm.group(3) or 0)
        ampm = m_ampm.group(4).lower()
        if ampm == "pm" and hour < 12:
            hour += 12
        elif ampm == "am" and hour == 12:
            hour = 0
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if day_word == "tomorrow" or (day_word == "" and target <= now):
                target += timedelta(days=1)
            remaining = (text[: m_ampm.start()] + text[m_ampm.end() :]).strip()
            return target, remaining, None

    m_24 = _AT_24H_PATTERN.search(text)
    if m_24:
        day_word = (m_24.group(1) or "").lower()
        hour = int(m_24.group(2))
        minute = int(m_24.group(3))
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if day_word == "tomorrow" or (day_word == "" and target <= now):
                target += timedelta(days=1)
            remaining = (text[: m_24.start()] + text[m_24.end() :]).strip()
            return target, remaining, None

    m_ambig = _AMBIGUOUS_TIME_PATTERN.search(text)
    if m_ambig:
        phrase = m_ambig.group(1)
        remaining = (text[: m_ambig.start()] + text[m_ambig.end() :]).strip()
        return None, remaining, f"You mentioned '{phrase}'. What exact time would you like?"

    return None, text, None


def parse_reminder_text(
    text: str,
    timezone: str | None = None,
    now: datetime | None = None,
) -> ReminderParseResponse:
    """Parse a natural-language reminder or to-do request into a confirmation draft."""
    tz, tz_name = _resolve_tz(timezone)
    current = now.astimezone(tz) if now else datetime.now(tz)
    stripped = text.strip()

    if _LIST_PATTERN.search(stripped):
        return ReminderParseResponse(
            intent="list_reminders",
            draft=None,
            confirmation_text="Showing your open reminders and to-dos.",
        )

    m_complete = _COMPLETE_PATTERN.match(stripped)
    if m_complete:
        query = _clean_title(m_complete.group(1))
        if query:
            return ReminderParseResponse(
                intent="complete_reminder",
                draft=ReminderDraft(
                    title=query,
                    timezone=tz_name,
                    needs_confirmation=True,
                    target_query=query,
                ),
                confirmation_text=f"Mark '{query}' as completed?",
            )

    m_delete = _DELETE_PATTERN.match(stripped)
    if m_delete:
        query = _clean_title(m_delete.group(1))
        if query:
            return ReminderParseResponse(
                intent="delete_reminder",
                draft=ReminderDraft(
                    title=query,
                    timezone=tz_name,
                    needs_confirmation=True,
                    target_query=query,
                ),
                confirmation_text=f"Delete '{query}' from your reminders?",
            )

    is_reminder = bool(_REMIND_PREFIX.match(stripped))
    is_todo = bool(_TODO_PREFIX.match(stripped) or _SHOPPING_SUFFIX.search(stripped))

    body = _REMIND_PREFIX.sub("", stripped)
    body = _TODO_PREFIX.sub("", body)
    body = _SHOPPING_SUFFIX.sub("", body)

    due_at, remaining, clarification = _extract_due_at(body, current)
    title = _clean_title(remaining)

    if not title:
        return ReminderParseResponse(
            intent="unknown",
            draft=None,
            confirmation_text="I didn't catch what you want to be reminded about.",
            clarification_question="What should the reminder or to-do say?",
        )

    if due_at is not None or is_reminder:
        intent = "create_reminder" if due_at is not None else "create_todo"
        if due_at is not None:
            when = _format_due_human(due_at, current)
            conf_text = f"Create reminder: {title} {when}?"
        else:
            conf_text = f"Create to-do: {title}?"
        return ReminderParseResponse(
            intent=intent,
            draft=ReminderDraft(
                title=title,
                due_at=due_at,
                timezone=tz_name,
                needs_confirmation=True,
            ),
            confirmation_text=conf_text,
            clarification_question=clarification,
        )

    if is_todo or len(title) > 0:
        return ReminderParseResponse(
            intent="create_todo",
            draft=ReminderDraft(
                title=title,
                due_at=None,
                timezone=tz_name,
                needs_confirmation=True,
            ),
            confirmation_text=f"Add to-do: {title}?",
            clarification_question=clarification,
        )

    return ReminderParseResponse(
        intent="unknown",
        draft=None,
        confirmation_text="I couldn't understand that reminder request.",
        clarification_question="Try saying 'Remind me to take medicine at 9 PM'.",
    )


_LLM_SYSTEM_PROMPT = """You are a simple reminder and to-do parser for an accessibility app.
Extract the user's intent into strict JSON with keys:
- "intent": one of "create_reminder", "create_todo", "list_reminders", "complete_reminder", "delete_reminder", "unknown"
- "title": short clean title (string or null)
- "notes": optional notes (string or null)
- "due_at": ISO-8601 datetime with timezone offset if a specific time was given, else null
- "target_query": search text if intent is complete_reminder or delete_reminder, else null
- "confirmation_text": short natural sentence asking the user to confirm (e.g. "Create reminder: Take medicine today at 9:00 PM?")
- "clarification_question": question if time/action is ambiguous, else null

Never invent a time if none was given. Output ONLY valid JSON."""


def _llm_config() -> tuple[str | None, str, str]:
    api_key = os.getenv("OPENROUTER_API_KEY") or os.getenv("REMINDER_LLM_API_KEY")
    base_url = os.getenv("REMINDER_LLM_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")
    model = os.getenv("REMINDER_LLM_MODEL", "meta-llama/llama-3.3-70b-instruct:free")
    return api_key, base_url, model


async def parse_reminder_with_llm(
    text: str,
    timezone: str | None = None,
    now: datetime | None = None,
) -> ReminderParseResponse:
    """Primary LLM parser via OpenRouter; falls back to rule-based if unset or on error."""
    api_key, base_url, model = _llm_config()
    if not api_key:
        logger.warning("openrouter_api_key_not_set_using_rule_based_fallback")
        return parse_reminder_text(text=text, timezone=timezone, now=now)

    tz, tz_name = _resolve_tz(timezone)
    current = now.astimezone(tz) if now else datetime.now(tz)
    user_prompt = (
        f"Current time: {current.isoformat()} ({tz_name})\n"
        f"User request: {text.strip()}"
    )

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{base_url}/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "temperature": 0,
                    "messages": [
                        {"role": "system", "content": _LLM_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                },
            )
            resp.raise_for_status()
            content = resp.json()["choices"][0]["message"]["content"].strip()
            if content.startswith("```"):
                content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content)
            data = json.loads(content)

        intent = data.get("intent", "unknown")
        title = data.get("title")
        due_raw = data.get("due_at")
        due_at = datetime.fromisoformat(due_raw) if due_raw else None
        draft = (
            ReminderDraft(
                title=title,
                notes=data.get("notes"),
                due_at=due_at,
                timezone=tz_name,
                needs_confirmation=True,
                target_query=data.get("target_query"),
            )
            if title and intent not in ("list_reminders", "unknown")
            else None
        )
        return ReminderParseResponse(
            intent=intent,
            draft=draft,
            confirmation_text=data.get("confirmation_text")
            or "Please confirm this reminder.",
            clarification_question=data.get("clarification_question"),
        )
    except Exception:
        logger.warning("reminder_llm_parse_failed_falling_back", exc_info=True)
        return parse_reminder_text(text=text, timezone=timezone, now=now)
