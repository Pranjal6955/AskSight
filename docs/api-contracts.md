# AskSight API Contract

**Status:** agreed, implemented on the branch that carries this file.
**Last updated:** 29 November 2026

This is the contract the mobile app codes against. It is the source of truth for
request/response shapes, status codes, error bodies, pagination and upload
fields. Change it here first, then in code.

---

## 1. Conventions

### Base URL

No version prefix. All routes are unprefixed, matching the `/auth/*` routes
that already ship. The mobile client calls `EXPO_PUBLIC_API_URL` + path.

**Decision:** keep the unprefixed convention. A `/api/v1` prefix was proposed
in the original phase plan; adopting it now would split the API across two
conventions and force a breaking change on every existing route later. If a
version prefix is ever wanted, it should be introduced for *all* routes at
once, with the mobile client updated in the same change.

### Authentication

All routes except `POST /auth/signup`, `POST /auth/login`, `POST /auth/refresh`,
`POST /auth/logout` and the health routes require a bearer token:

```
Authorization: Bearer <access_token>
```

Tokens are HS256 JWTs carrying `sub` (user id) and `exp`:

| Token | Lifetime | Where it lives | Body field |
|---|---|---|---|
| Access token | 30 minutes | memory, sent as `Authorization: Bearer` | `access_token` |
| Refresh token | 30 days | app secure storage, posted to `/auth/refresh` | `refresh_token` |

Login and refresh return both tokens. Every refresh **rotates** the refresh
token: the old one is deleted server-side and stops working, so a stolen token
has a bounded life. The refresh token carries a `type` claim, and the server
rejects it anywhere an access token is expected (and vice versa), so the two
kinds can never be swapped. `POST /auth/logout` deletes the session and is
idempotent.

**Decision:** refresh tokens and persistent sessions were added for the mobile
app: a returning user stays signed in instead of restarting at the sign-in
screen on every cold start. Revocation state is one `Session` row per refresh
token; token expiry itself lives in the JWT's own `exp` claim, so no scheduled
cleanup job is needed.

### Errors

Every error body is:

```json
{ "detail": "Could not read the image. Please retake the photo and try again." }
```

`detail` is always a **complete, human-readable sentence** for errors we
raise — no status codes, no field paths, no stack traces. The mobile client
shows `detail` verbatim, so the backend owns the wording.

FastAPI's built-in request-validation failures (422) keep their array form:

```json
{ "detail": [{ "loc": ["body", "email"], "msg": "value is not a valid email address" }] }
```

The mobile client maps these to friendly sentences already.

Status codes used:

| Code | Meaning |
|---|---|
| 200 / 201 | Success (`201` only on signup and image upload) |
| 400 | Malformed pagination cursor on `GET /history` |
| 401 | Missing, malformed, or expired token; wrong credentials |
| 404 | Resource does not exist **or** belongs to another user |
| 409 | Email already registered |
| 413 | Upload larger than the size limit |
| 415 | Unsupported content type |
| 422 | Body failed validation, or the image/audio could not be decoded |
| 429 | Rate limit exceeded |
| 502 / 503 | Upstream provider (Sarvam, model) failed or is unavailable |
| 504 | Upstream provider timed out |

**Ownership rule:** a resource owned by another user returns **404, not 403**.
A 403 tells an attacker that the id exists.

### Request IDs

Every response carries `X-Request-ID`. A client-supplied id is echoed when it
matches `^[A-Za-z0-9._-]{1,64}$` (so a hostile header cannot inject newlines
into a log line); anything else is replaced with a generated UUID4. The id
appears in every structured log line and is the key for correlating a mobile
report with a server log line.

### Limits

| Thing | Limit | Enforced |
|---|---|---|
| Image upload | 10 MB, JPEG/PNG only | `POST /images` |
| Question | 0–500 characters, optional except for `find_object` (blank = Describe Mode) | `POST /ask` |
| Audio upload | 15 MB | `POST /stt` |
| TTS text | 1–2000 characters | `POST /tts` |
| Page size | 1–50, default 20 | `GET /history` |
| Auth requests | 10 per minute per IP | `POST /auth/signup`, `/login`, `/refresh`, `/logout` |
| Uploads, questions, speech | 30 per minute per authenticated user | `POST /images`, `POST /ask`, `POST /stt`, `POST /tts` |

Rate limits are in-memory (per process) and answer **429** with
`"Too many requests. Please wait a moment and try again."`. GET endpoints are
never rate-limited. Per-IP limits need real client addresses: behind a reverse
proxy, start uvicorn with `--proxy-headers --forwarded-allow-ips=<proxy ip>`.

### Model versioning

Every answer records the `model_version` that produced it (`v0.1-colab`,
`mock-0.0.0`, …). It is returned in the ask response and stored on the history
entry, so a past answer can always be traced to the checkpoint that made it.

---

## 2. Health

Unauthenticated. Exposes no secrets.

### `GET /health/live`

```json
{ "status": "ok" }
```

Process is up. Always 200 if the process can serve traffic.

### `GET /health/ready`

```json
{ "status": "ok", "checks": { "database": "ok", "model": "ok" } }
```

`200` only when the database answers a probe query **and** the inference
service is loaded and ready; `503` otherwise, with the failing check marked
`"unavailable"`. The response never includes the connection string, checkpoint
path, or driver errors.

During local development the mock inference service reports ready; check
`model_version` on `/health/model` (it is `mock-0.0.0`) to confirm that no real
checkpoint is loaded.

### `GET /health/model`

Operational view of the inference service. Unauthenticated; exposes no secrets
or user content.

```json
{
  "status": "ok",
  "ready": true,
  "model_version": "v0.1-colab",
  "stats": {
    "requests": 42,
    "failures": 0,
    "timeouts": 0,
    "queue_time_median_s": 0.001,
    "generation_time_median_s": 0.22,
    "latency_median_s": 0.224,
    "latency_p95_s": 0.284,
    "process_rss_mb": 512.0
  }
}
```

`200` when the model is ready. `503` with
`{ "status": "unavailable", "ready": false, "stats": {} }` when the checkpoint
failed to load or the service is still warming up. `stats` is the model
service's own `service.stats()`; the development mock returns a minimal object.
Load failures are logged server-side and are never included in the response.

---

## 3. Authentication

### `POST /auth/signup`

```json
{ "name": "Ada Lovelace", "email": "ada@example.com", "password": "password123" }
```

| Field | Rules |
|---|---|
| `name` | 2–100 characters, trimmed |
| `email` | valid email, lowercased before storage |
| `password` | 8–128 characters |

**201**

```json
{ "id": "clx...", "name": "Ada Lovelace", "email": "ada@example.com", "createdAt": "2026-11-11T09:00:00Z" }
```

**409** — email already registered. **422** — validation failed.

Signup does not return a token; the client calls `/auth/login` immediately after.

### `POST /auth/login`

```json
{ "email": "ada@example.com", "password": "password123" }
```

**200**

```json
{ "access_token": "<jwt>", "refresh_token": "<jwt>", "token_type": "bearer" }
```

**401** — email or password wrong. The message does not say which.

Creates one session row; its id is embedded in the refresh token.

### `POST /auth/refresh`

No bearer header — the refresh token goes in the body:

```json
{ "refresh_token": "<jwt>" }
```

**200** — same shape as login, with a **new** access token and a **new**
refresh token. The posted refresh token is consumed: replaying it afterwards
returns **401** with `"Invalid or expired session. Please sign in again."`.

**401** — token invalid, expired, not a refresh token, or its session was
already rotated or logged out. **422** — body missing `refresh_token`.

### `POST /auth/logout`

```json
{ "refresh_token": "<jwt>" }
```

**204** — session deleted (idempotent: logging out twice still succeeds).
**401** — the token itself is not a valid refresh token. **422** — body missing
`refresh_token`.

After logout the refresh token can no longer be exchanged. Outstanding access
tokens keep working until they expire (≤ 30 minutes); that window is the
accepted trade-off of stateless access tokens.

### `GET /auth/me`

**200** — same body as signup. **401** — token invalid or expired. A refresh
token sent as a bearer token is also rejected here with **401**.

---

## 4. Images

Images are uploaded once and then referenced by id, so several questions can
be asked about the same photo without re-uploading it.

### `POST /images`

`multipart/form-data`

| Field | Type | Notes |
|---|---|---|
| `file` | file | required. JPEG or PNG, ≤ 10 MB |

**201**

```json
{ "id": "clx...", "mime_type": "image/jpeg", "size_bytes": 284193, "width": 1024, "height": 768, "created_at": "2026-11-11T09:01:00Z" }
```

**413** — over the size limit. **422** — could not be decoded, empty, or a
format other than JPEG/PNG.

Validation is on the **decoded** bytes, not the filename or the declared
content type: the file is decoded with Pillow and the real format is checked.
A `.png` file containing JPEG bytes is accepted as JPEG and stored as such; a
file that is not an image at all is rejected. The client-provided filename is
**never** used as a path.

**Decision — storage:** local disk under `backend/storage/` for development,
`STORAGE_BACKEND=s3` (any S3-compatible endpoint, boto3 + the standard AWS
credential chain, `STORAGE_S3_BUCKET` / `STORAGE_S3_PREFIX`) for production,
behind one `app/core/storage.py` interface (`save` / `read` / `delete`) so the
routes never know which backend is in use. Storage keys are opaque
(`<uuid4-hex>.<ext>`) and never derived from user-supplied names.

**Decision — retention:** images are stored **until the user deletes them**
with `DELETE /images/{id}`. There is no automatic expiry, and deleting history
does not delete images. Deleting an image removes its bytes and its row, and
cascades to the history entries that used it.

### `GET /images/{image_id}`

Returns the raw bytes with `Content-Type` set to the stored MIME type.

**200** — image bytes. **404** — unknown id, or owned by another user.

The mobile app uses this to show the photo it asked about. Bytes go through the
API rather than a signed URL: the images are private, and the app already
authenticates every request, so a second auth mechanism would add complexity
for no gain.

**404** with `"This image is no longer available. Please upload it again."`
also covers a row whose stored bytes are missing — the message tells the user
exactly what to do.

### `DELETE /images/{image_id}`

**204** — row and bytes removed; history entries that referenced the image are
cascade-deleted with it. **404** — unknown id or owned by another user (the
bytes are left untouched).

Bytes are deleted **before** the row: a crash mid-delete then leaves a history
entry whose image reads 404, never a photo the user deleted still sitting in
storage.

---

## 5. Speech-to-text (Sarvam proxy)

The API key stays server-side. The mobile app never sees it.

### `POST /stt`

`multipart/form-data`

| Field | Type | Notes |
|---|---|---|
| `file` | file | required. Recorded audio, ≤ 15 MB |

**200**

```json
{ "transcript": "what does this sign say", "language": "en-IN" }
```

`language` is the language the audio was spoken in, preserved from the audio
where the provider can detect it.

**413** — over the size limit. **415** — unsupported audio format (magic-byte
checked: WAV, MP3, OGG, FLAC, MP4/M4A, AIFF, AMR, WebM are recognised; the
declared Content-Type of the upload is never trusted). **422** — empty audio
or the provider rejected it. **429** — the provider is rate-limiting us (same
sentence as our own limits). **502 / 504** — the provider failed or timed out.

**Decision:** the STT provider is called behind a service module with the same
interface as a mock, so tests never call Sarvam and the endpoint works in
development without a key. `SARVAM_API_KEY` is optional at boot; when it is
absent the endpoint returns **503** with a clear message rather than failing
obscurely.

---

## 6. Text-to-speech (Sarvam proxy)

### `POST /tts`

`application/json`

```json
{ "text": "The sign says no parking.", "language": "en-IN", "voice": "female" }
```

| Field | Rules |
|---|---|
| `text` | 1–2000 characters, non-blank |
| `language` | optional, defaults to `DEFAULT_LANGUAGE` (`en-IN`) |
| `voice` | optional, provider default when omitted |

**200** — audio bytes.

```
Content-Type: audio/mpeg
```

**422** — empty or oversized text, or the provider rejected the input.
**429** — the provider is rate-limiting us. **502 / 504** — provider failed or
timed out. **503** — no API key configured.

Generated speech is returned as bytes, not base64 inside JSON — a base64
payload would inflate it by a third and force the whole clip through memory.
Speech is generated at 1.0x pace, 1.0x loudness and 0.01 temperature (low
variation) with the `shubh_enhi_companion` Hinglish voice; it is not stored on
the server and is discarded after the response.

### `GET /tts`

Native audio players cannot send a POST body, so the same stream is available
with query parameters. The access token still goes in the `Authorization`
header.

```
GET /tts?text=The%20sign%20says%20no%20parking.&language=en-IN&voice=shubh_enhi_companion
```

`text` has the same rules (1–2000 non-blank characters); `language` and `voice`
are optional. Response and errors match `POST /tts`. Because the text is in the
URL, clients should use POST unless the player needs progressive streaming.

---

## 7. Ask

### `POST /ask`

`application/json`

```json
{ "image_id": "clx...", "mode": "find_object", "question": "my keys" }
```

| Field | Rules |
|---|---|
| `image_id` | required, 1–100 characters. An image owned by the caller |
| `mode` | optional, default `custom`. One of `describe`, `read_text`, `find_object`, `read_label`, `custom`. |
| `question` | optional, up to 500 characters. Required (trimmed target) for `find_object`; ignored by `describe`, `read_text` and `read_label`; trimmed and sent as-is for `custom`. Omitting it uses Describe Mode. |

The server maps `mode` to its own prompt template; clients stay thin and never
choose the wording. History keeps the raw question for `custom`, the target for
`find_object`, and short labels for the other fixed modes.

**200**

```json
{
  "entry_id": "clx...",
  "answer": "The sign says no parking.",
  "model_version": "v0.1-colab",
  "created_at": "2026-11-11T09:02:00Z"
}
```

The `request_id` of every response, including this one, is in the
`X-Request-ID` header, not the body.

**401** — not authenticated. **404** — unknown `image_id` or owned by another
user (identical bodies, so ids cannot be probed); also **404**
`"This image is no longer available. Please upload it again."` when the stored
bytes are gone. **422** — invalid `mode`, oversized question/target, empty
`find_object` target (`"Please tell me what to look for."`), or the model
rejected the input (a sentence from the model path), or camera guidance for a
too-dark/too-blurry photo before any model call. **500** — the answer was
produced but could not be saved to history (`"The answer could not be saved to
history."`). **503** — the inference service is unavailable
(`"The model is unavailable right now. Please try again later."`). **504** — the
model did not answer within **30 seconds**.

The call persists the question, the answer, the image association, the
timestamp and the model version, and returns the new history entry id so the
app can navigate to it. Old clients that omit `mode` keep the `custom`
behavior.

There is deliberately **no confidence score** in the response. A number that
has not been calibrated against real data is worse than no number — the app
would present a fabricated certainty to a user who cannot check it. The
"please verify this" prompt is driven by the measured image-quality results
from the model track, not by an invented per-answer probability.

**Decision:** the image is uploaded separately rather than posted inline with
the question. It keeps one code path for the "ask another question about the
same photo" flow, avoids re-uploading megabytes for a follow-up, and lets the
API measure upload latency separately from inference latency.

---

## 8. History

### `GET /history`

Query parameters:

| Name | Default | Notes |
|---|---|---|
| `limit` | 20 | 1–50 |
| `cursor` | — | opaque cursor from a previous page |

**200**

```json
{
  "items": [
    {
      "id": "clx...",
      "question": "what does this sign say",
      "answer": "The sign says no parking.",
      "image_id": "clx...",
      "image_url": "/images/clx...",
      "model_version": "v0.1-colab",
      "created_at": "2026-11-11T09:02:00Z"
    }
  ],
  "next_cursor": "eyJjcmVhdGVkX2F0IjoiMjAyNi0xMS0xMVQwOToyMDowMFoifQ",
  "has_more": true
}
```

Cursor pagination, newest first by `created_at` (ties broken by id), so rows
added or removed between pages cannot duplicate or skip entries. `next_cursor`
is `null` on the last page. A malformed or forged cursor returns **400**
`"Invalid pagination cursor."` Entries are always scoped to the authenticated
user; there is no way to read another user's history.

**401** — not authenticated. **422** — `limit` outside 1–50.

### `GET /history/{entry_id}`

**200** — one entry, same shape as an item above. **404** — unknown id or
owned by another user.

### `DELETE /history/{entry_id}`

Deletes the entry. **204** on success. **404** — unknown id or owned by
another user. The image stays: a user may still want to ask another question
about the same photo, and an in-flight `/ask` must not have its answer deleted
underneath it. Delete the photo explicitly with `DELETE /images/{image_id}`.

### `DELETE /history`

Deletes every history entry owned by the user. **204** on success. Other users'
data is untouched. Images are kept until deleted with `DELETE /images/{id}`.

---

## 9. Data model

```
User
  id, name, email, password (hashed), createdAt

Session                    # one per live refresh token
  id, userId -> User
  createdAt

Image
  id, ownerId -> User
  storageKey (opaque, unique)
  mimeType, sizeBytes, width, height
  createdAt

HistoryEntry
  id, ownerId -> User
  imageId -> Image
  question
  answer
  modelVersion
  createdAt
```

There are **no expiry columns**: retention is "until the user deletes it".
Deleting a user cascades to their sessions, images and history entries, and
the image bytes are removed from storage.

---

## 10. Open items

| Item | Status |
|---|---|
| Upload limit of 10 MB | assumed from the product brief; **no PRD exists in the repo** to confirm it |
| Retention ("until the user deletes it") | our decision, not from a PRD |
| Session-based API examples in the original brief | not implemented — this API is token-based, matching the code that already ships |
| `< 3s` inference / `< 5s` voice round-trip | targets to measure, not yet met |
| Confirmation prompt | the model returns a clarification answer when its output is empty; a confidence-driven clarification is not built |
