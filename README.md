# AskSight

Accessibility assistant for blind and low-vision users: point a camera at something, ask a question by voice or text, and hear a spoken answer.

## Current stack

| Layer | Technology |
|---|---|
| Mobile app | Expo / React Native (`ui/`) |
| Backend API | FastAPI + Prisma + PostgreSQL (`backend/`) |
| Model | `Qwen/Qwen3-VL-4B-Instruct` with optional QLoRA adapter |
| Model serving | Hugging Face Gradio Space on GPU (A10) |
| Speech | Sarvam STT/TTS via backend proxy |
| Storage | Local files in dev, S3-compatible in production |

## How it works

1. User captures/uploads an image and asks a question (voice or text).
2. Mobile app calls the FastAPI backend with a bearer token.
3. Backend stores/reads the image, runs image-quality checks, and calls the inference service.
4. Inference is either a **HF Space proxy** (`ASKSIGHT_HF_SPACE_URL`) or a **local checkpoint** (`ASKSIGHT_MODEL_CHECKPOINT`); otherwise a dev mock.
5. Answer is cleaned for TTS, saved to history, and returned to the app for display and speech playback.

## Repository layout

```text
AskSight/
├── backend/          # FastAPI app, Prisma schema, tests, model package
│   └── model/        # Qwen3-VL engine, QLoRA notebook, model tests
├── ui/               # Expo mobile app
├── docs/             # API contracts and feature plans
└── README.md
```

## Quick start

### Backend

```bash
cd backend
python3 -m venv venv
source venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
# set DATABASE_URL and JWT in .env
prisma generate
prisma migrate deploy
python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### Mobile app

```bash
cd ui
npm install
cp .env.example .env
npx expo start --clear
```

Set `EXPO_PUBLIC_API_URL` to your backend URL. For a phone on the same Wi-Fi, run backend with `--host 0.0.0.0`.

## Model deployment (current)

- **Train/fine-tune:** `backend/model/notebooks/finetune_qwen3_vl_qlora.ipynb` on Kaggle/Colab GPU (T4+). Produces a LoRA adapter checkpoint.
- **Serve:** upload checkpoint to the Hugging Face Space (A10) and load base model + adapter there.
- **AWS backend:** keep lightweight; set `ASKSIGHT_HF_SPACE_URL` to the Space URL. Do not run the model on AWS free tier.

See [`backend/model/README.md`](backend/model/README.md) for notebook details and [`backend/README.md`](backend/README.md) for backend env vars.

## Planned features

Planned next features are documented in [`docs/feature-plan-multiturn-reminders-quick-actions.md`](docs/feature-plan-multiturn-reminders-quick-actions.md):

- Multi-turn follow-up on the same image
- Quick action modes (Describe, Read text, Find object, Read label)
- Simple reminders/to-dos (confirmed, non-autonomous)

## Documentation

- [Backend README](backend/README.md)
- [Model README](backend/model/README.md)
- [Mobile app README](ui/README.md)
- [API contracts](docs/api-contracts.md)
- [Feature plan](docs/feature-plan-multiturn-reminders-quick-actions.md)
