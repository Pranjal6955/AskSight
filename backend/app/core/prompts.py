"""Server-owned prompt templates for the Quick Action modes."""

from app.core.inference import MAX_QUESTION_CHARS

READ_TEXT = (
    "Read all visible text in the image. Preserve important numbers and labels. "
    "If text is unclear, say what is unclear."
)
FIND_OBJECT = (
    "Look for: {target}. Tell the user whether it is visible, where it is using "
    "clock-face or left/right, and how close it appears. If not visible, say so clearly."
)
READ_LABEL = (
    "Read medicine/product label details carefully: name, dosage, expiry, warnings. "
    "Do not guess unclear text."
)

MISSING_TARGET = "Please tell me what to look for."
TOO_LONG = "That request is too long. Please shorten it and try again."

HISTORY_LABELS = {
    "describe": "Describe this photo.",
    "read_text": "Read visible text.",
    "find_object": "Find an object.",
    "read_label": "Read label details.",
}


def prompt_for(mode: str, question: str | None) -> str | None:
    """The question to send to the model; None keeps the model's Describe Mode."""
    if mode == "describe":
        return None
    if mode == "find_object":
        target = " ".join((question or "").split())
        if not target:
            raise ValueError(MISSING_TARGET)
        prompt = FIND_OBJECT.format(target=target)
    elif mode == "read_text":
        prompt = READ_TEXT
    elif mode == "read_label":
        prompt = READ_LABEL
    else:
        prompt = (question or "").strip() or None

    if prompt and len(prompt) > MAX_QUESTION_CHARS:
        raise ValueError(TOO_LONG)
    return prompt


def history_question(mode: str, question: str | None) -> str:
    """Keep history readable with the text the user actually meant."""
    if mode in {"custom", "find_object"}:
        return (question or "").strip() or HISTORY_LABELS["describe"]
    return HISTORY_LABELS.get(mode, HISTORY_LABELS["describe"])
