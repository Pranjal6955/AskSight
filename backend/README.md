# AskSight Backend

FastAPI backend for auth, image upload/storage, visual question answering, history, and speech proxying.

## Requirements

- Python 3.12+
- PostgreSQL
- `DATABASE_URL` and `JWT` configured

## Local setup

```bash
cd backend
python3 -m venv venv
source venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

Set required env vars in `.env`:

```env
DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require"
JWT="a-long-random-secret-at-least-32-characters"
```

Generate a JWT secret:

```bash
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

## Database

```bash
prisma generate
prisma migrate deploy
```

If an existing DB already has the initial `User` table but no Prisma migration history:

```bash
prisma migrate resolve --applied 20261111000000_init
prisma migrate deploy
```

## Run

```bash
python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Behind a reverse proxy, add `--proxy-headers --forwarded-allow-ips=<proxy ip>`.

Useful endpoints:

- Swagger: `http://localhost:8000/docs`
- Liveness: `/health/live`
- Readiness: `/health/ready`
- Model status: `/health/model`
- Metrics: `/metrics` (keep internal)

`/health/ready` requires database and inference service to be ready.

## Inference modes

The backend selects inference in this order (`app/core/inference.py`):

1. **HF Space proxy** — `ASKSIGHT_HF_SPACE_URL` set. Backend sends image/question to the Gradio Space. Best for AWS free tier; no local torch/GPU needed.
2. **Local checkpoint** — `ASKSIGHT_MODEL_CHECKPOINT` set and HF Space URL empty. Loads `asksight_model` locally. Needs model deps and suitable GPU for good latency.
3. **Dev mock** — neither set. `/ask` returns `[mock answer]`.

### Recommended production setup (AWS free tier + HF Space A10)

```env
ASKSIGHT_HF_SPACE_URL="https://your-space.hf.space"
ASKSIGHT_MODEL_ID="Qwen/Qwen3-VL-4B-Instruct"
HF_TOKEN=""                      # optional
ASKSIGHT_MODEL_CHECKPOINT=""     # leave empty
ASK_TIMEOUT_SECONDS=90           # increase if Space cold starts
```

### Local checkpoint setup

```bash
cd model
pip install -e .
```

```env
ASKSIGHT_HF_SPACE_URL=""
ASKSIGHT_MODEL_CHECKPOINT="/absolute/path/to/checkpoints/asksight-v1"
ASK_TIMEOUT_SECONDS=30
```

The checkpoint can be a full model directory or a LoRA adapter directory containing `adapter_config.json`.

## Speech

Sarvam STT/TTS is proxied through `/stt` and `/tts`. Set `SARVAM_API_KEY` to enable real speech; if empty, speech endpoints return `503`.

## Answer polish

Set `OPENROUTER_API_KEY` to rewrite each answer into grammatical spoken sentences before it is saved and read aloud. With no key, or if the LLM fails, the original answer is kept. Model and endpoint are configurable with `ANSWER_WRITER_MODEL` and `ANSWER_WRITER_BASE_URL`.

## Tests and checks

```bash
python -m pytest -q
ruff check .
ruff format --check .
```

## Related docs

- [API contracts](../docs/api-contracts.md)
- [Feature plan: follow-up, quick actions](../docs/feature-plan-multiturn-quick-actions.md)
- [Model README](model/README.md)
