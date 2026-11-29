# AskSight Mobile App

Expo + React Native client for AskSight.

## What it does

- Sign up / sign in / restore session
- Capture or pick a photo
- Ask a question by text or microphone (speech-to-text)
- Send image + question to backend `/ask`
- Read/show answer and play text-to-speech
- View/delete history

The app talks to the **FastAPI backend** only. The backend handles model inference (HF Space proxy or local checkpoint), storage, auth, history, and speech.

## Setup

```bash
cd ui
npm install
cp .env.example .env
```

Set `EXPO_PUBLIC_API_URL` in `.env`:

- Local dev: leave empty to use Expo host / emulator defaults
- Device on same Wi-Fi: use your machine IP, e.g. `http://192.168.1.10:8000`
- Deployed backend: use your API URL

`EXPO_PUBLIC_API_URL` is embedded at build time. Use HTTPS for real distribution.

Start backend first (`backend/README.md`), then:

```bash
npx expo start --clear
```

## Auth flow

- Signup creates account, then signs in.
- Login stores refresh token in secure storage (localStorage on web).
- Cold start rotates refresh token via `/auth/refresh`.
- Sign out clears local session and revokes refresh token.

## Checks

```bash
npm run lint
npm run format:check
npx tsc --noEmit
npx expo export --platform web
```

Apply formatting:

```bash
npm run format
```

## Notes

- The temporary `withHttpApiAccess` plugin in `app.json` allows HTTP for testing. Remove it and rebuild when moving to HTTPS.
- For deployed model behavior, configure backend `ASKSIGHT_HF_SPACE_URL`; the mobile app does not call the HF Space directly.
