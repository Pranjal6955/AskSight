# AskSight Feature Plan: Multi-turn Follow-up and Quick Actions

**Status:** Phase 1 (Quick Action Modes), Phase 2 (Multi-turn `/ask`), and `/conversations` list/detail endpoints implemented
**Last updated:** 29 November 2026

This doc describes two features to add next. It follows the existing AskSight conventions: FastAPI backend, Expo mobile app, bearer-token auth, human-readable `detail` errors, ownership returns `404` (never `403`), and HF Space for model inference while AWS backend stays lightweight.

## Why these two

| Feature | User value | Effort | Fits current app |
|---|---|---:|---|
| Multi-turn follow-up | Ask “What about the left side?” without repeating context | Medium | Extends existing `/ask` + history |
| Quick action modes | One-tap common tasks: Read text, Describe scene, Find object | Low | Mostly UI + prompt presets |

**Not in this plan:** full autonomous agent, document RAG, live video object tracking, face recognition. These need more infra, privacy review, or model capability than the current MVP.

## Current baseline

- `/ask` takes `image_id` and optional `question`, returns one answer and creates one `HistoryEntry`.
- History stores flat question/answer rows per image.
- Model runs on HF Space (A10) through `ASKSIGHT_HF_SPACE_URL`; AWS free-tier backend proxies requests and should not load torch/model.
- Speech already exists via `/stt` and `/tts`.

## 1. Multi-turn Follow-up

### Goal

Let the user ask follow-up questions about the same photo. The model should understand references like “it”, “that label”, “on the left”.

### User experience

1. User uploads/takes photo and asks a question.
2. App shows answer as usual.
3. User types/speaks a follow-up; app keeps the same image selected.
4. Conversation appears as a chat thread for that image/session.
5. User can start “New photo” to clear context.

### Product rules

- Follow-ups are tied to **one image** and **one conversation**.
- Default context window: last **6 turns** (3 user questions + 3 answers) or ~1500 chars, whichever is smaller. Older turns stay in history but are not sent to model.
- If image is deleted, conversation becomes unreadable and returns `404`.
- Model/service failure returns normal `503/504` with clear `detail`; no partial history row is written.
- Do not claim memory across different photos unless explicitly designed later.

### Data model

Add a conversation container. Keep `HistoryEntry` compatible during migration, or replace it with messages.

**Option A (recommended, simple migration):** add `Conversation` and `Message`.

```prisma
model Conversation {
  id        String   @id @default(cuid())
  ownerId   String
  imageId   String
  title     String?  // optional, e.g. first question
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  owner    User      @relation(fields: [ownerId], references: [id], onDelete: Cascade)
  image    Image     @relation(fields: [imageId], references: [id], onDelete: Cascade)
  messages Message[]

  @@index([ownerId, updatedAt])
}

model Message {
  id             String   @id @default(cuid())
  conversationId String
  ownerId        String
  role           String   // "user" | "assistant"
  content        String
  modelVersion   String?  // assistant messages only
  createdAt      DateTime @default(now())

  conversation Conversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  owner        User         @relation(fields: [ownerId], references: [id], onDelete: Cascade)

  @@index([conversationId, createdAt])
}
```

Migration path: create conversation/message rows for new asks; optionally backfill old `HistoryEntry` rows into single-message-pair conversations.

### API changes

#### `POST /ask` (extend, backward compatible)

Request:

```json
{
  "image_id": "clx...",
  "question": "What about the text on the right?",
  "conversation_id": "clx..." 
}
```

- `question` remains optional for Describe Mode.
- `conversation_id` optional. If omitted, backend creates a new conversation for that image.
- If provided, backend verifies `conversation_id` belongs to user and matches `image_id`; otherwise `404`.

Response:

```json
{
  "entry_id": "clx...",
  "conversation_id": "clx...",
  "answer": "The text on the right says Exit.",
  "model_version": "Qwen/Qwen3-VL-4B-Instruct",
  "created_at": "2026-11-29T10:00:00Z"
}
```

`entry_id` can remain the assistant message id for compatibility.

#### `GET /conversations`

List recent conversations, newest first.

```json
{
  "items": [
    {
      "id": "clx...",
      "image_id": "clx...",
      "image_url": "/images/clx...",
      "title": "What does this label say?",
      "last_message_at": "2026-11-29T10:00:00Z",
      "message_count": 4
    }
  ],
  "next_cursor": null,
  "has_more": false
}
```

#### `GET /conversations/{id}`

Returns conversation metadata and ordered messages.

#### `DELETE /conversations/{id}`

Deletes conversation/messages; image remains unless explicitly deleted.

### Inference / HF Space change

The HF Space currently answers one image+question. For follow-up, pass recent text turns:

```json
{
  "image": "<image>",
  "question": "What about the left side?",
  "history": [
    {"role": "user", "content": "Describe this photo."},
    {"role": "assistant", "content": "..."}
  ]
}
```

Implementation note: keep image as the same uploaded image; only text history changes. Cap history length before sending. If HF Space contract cannot change immediately, backend can pack recent turns into one prompt as a temporary fallback.

### UI changes

- Home screen becomes image + chat thread.
- After first answer, keep image and show input box below thread.
- Add “New question/photo” action.
- History tab can show conversations instead of flat entries; tapping opens thread.

### Risks

- **Context drift:** old turns may confuse model; cap history.
- **Latency/cost:** more tokens per request; keep history short.
- **Privacy:** history contains more user text; same ownership/delete rules apply.

## 2. Quick Action Modes

**Implemented:** 29 November 2026. The backend owns the prompt templates; the app sends only `mode` plus the target/question where needed.

### Goal

Give one-tap buttons for common accessibility tasks so users don’t have to type common questions.

### User experience

On home screen, after photo is selected/uploaded, show buttons:

| Button | Sends question/mode | Example answer style |
|---|---|---|
| Describe scene | `mode=describe` or preset question | Short scene description, hazards first |
| Read text | “Read all visible text clearly.” | OCR-like plain text |
| Find object | User enters object name after tap | “The bottle is near the right side.” |
| Read label / medicine | “Read the label, dosage, expiry date, and warnings.” | Careful label reading |
| Ask custom | existing freeform input | Current behavior |

### API shape

No new endpoint required. Extend `POST /ask`:

```json
{
  "image_id": "clx...",
  "mode": "describe | read_text | find_object | read_label | custom",
  "question": "Where is my keys?",
  "conversation_id": "clx..."
}
```

Rules:
- `mode` defaults to `custom`.
- `describe` may omit `question`.
- `find_object` requires `question`/target text; empty target returns `422` with `"Please tell me what to look for."`
- Backend maps mode to a fixed prompt template; user question is appended/sanitized.
- Prompt templates live server-side so mobile/web stay thin and wording is consistent.

### Prompt templates (server-owned)

- `describe`: use existing describe prompt.
- `read_text`: “Read all visible text in the image. Preserve important numbers and labels. If text is unclear, say what is unclear.”
- `find_object`: “Look for: <target>. Tell the user whether it is visible, where it is using clock-face or left/right, and how close it appears. If not visible, say so clearly.”
- `read_label`: “Read medicine/product label details carefully: name, dosage, expiry, warnings. Do not guess unclear text.”

### UI changes

- Horizontal chip row above question box.
- `Find object` opens small input/modal: “What should I look for?”
- Keep mic button; STT result fills custom question.
- Last used mode can be remembered locally for convenience.

### Risks

- **Wrong mode guess by user:** allow easy switch to custom question.
- **Overconfident OCR:** prompt must say “do not guess unclear text”.
- **Model quality:** read-text/label accuracy depends on image quality and fine-tune data.

## AWS Free Tier + HF Space Constraints

| Area | Constraint | Plan |
|---|---|---|
| AWS backend | No GPU, limited CPU/RAM | Keep backend as API/proxy; do not run model locally. |
| HF Space A10 | Cold starts / queue / quota | Keep prompts short; cap follow-up history; show loading state. |
| Database | Small free Postgres/Neon limits | Index by owner/date; paginate; avoid storing large blobs in DB. |
| Speech/model cost | External API/Space usage | Rate-limit ask endpoint; cache nothing sensitive. |

## Suggested rollout

1. **Phase 1 — Quick action modes**: lowest risk, no DB migration.
2. **Phase 2 — Multi-turn follow-up**: add conversation/message model and HF Space history input.

## Acceptance checklist

- [x] Quick mode buttons send correct mode and backend uses server-owned prompt templates.
- [x] Follow-up question with `conversation_id` uses same image and recent turns.
- [x] Conversation/history access is owner-only; foreign ids return `404`.
- [x] `/ask` backward compatibility preserved for old clients (`image_id`, optional `question`).
- [x] `GET /conversations`, `GET /conversations/{id}`, `DELETE /conversations/{id}` endpoints implemented.
- [x] Docs updated in `docs/api-contracts.md` when implemented.