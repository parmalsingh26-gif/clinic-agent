# Arogya Assistant

AI-powered clinic front-desk assistant for WhatsApp with appointment booking, queue checks, doctor approvals, and daily report generation.

## Quick Start

1. Copy env template:
   - `cp .env.example .env`
2. Fill required values in `.env`:
   - `GEMINI_API_KEY` (recommended if you want Gemini)
   - `OPENAI_API_KEY` (optional fallback; needed for Whisper audio transcription)
   - `WHATSAPP_VERIFY_TOKEN`
   - `WHATSAPP_ACCESS_TOKEN`
   - `WHATSAPP_PHONE_NUMBER_ID`
   - `DOCTOR_PHONE_NUMBER`
3. Install dependencies:
   - `npm install`
4. Start webhook server:
   - `npm run dev:server`
5. Start scheduler (separate terminal):
   - `npm run dev:scheduler`
6. Open dashboard:
   - `http://localhost:3000/dashboard`

## Webhook Routes

- `GET /webhook`
  - Used by WhatsApp Cloud API for verification.
  - Must match `WHATSAPP_VERIFY_TOKEN`.
- `POST /webhook`
  - Receives incoming text/audio/image messages.
  - Routes patient messages to AI logic.
  - Routes doctor messages to approval logic when sender matches `DOCTOR_PHONE_NUMBER`.

## Dashboard Integration

- UI file: `clinic-agent-dashboard.html`
- Served by backend at:
  - `GET /dashboard`
  - `GET /clinic-agent-dashboard.html`
- Backend endpoints added for live wiring:
  - `GET /api/dashboard/stats?clinicId=...`
  - `GET /api/dashboard/appointments?clinicId=...`
  - `POST /api/dashboard/approve` with JSON:
    - `{ "appointmentId": "apt_xxx", "when": "today" }`
    - `{ "appointmentId": "apt_xxx", "when": "tomorrow" }`

## Appointment Flow

- AI collects mandatory fields step-by-step:
  - Name, age, address, expected arrival time, issue details.
- Booking logic uses IST cutoff:
  - Before 2:00 PM IST -> `Booked`
  - At/after 2:00 PM IST -> `Pending`
- Queue responses are generated from database queries (no guessed token numbers).

## Audio + Image Handling

- Audio:
  - WhatsApp media is downloaded via Graph API.
  - Audio is transcribed with Whisper (`openai.audio.transcriptions.create`) using `OPENAI_API_KEY`.
  - Transcribed text is treated exactly like user-typed input and passed to AI.
- Image:
  - WhatsApp image is downloaded via Graph API.
  - Image is analyzed with Gemini Vision when `GEMINI_API_KEY` is present; otherwise OpenAI Vision fallback.
  - Vision prompt:
    - `Extract any medical context, visible symptoms, or prescription details from this image.`
  - Extracted context is appended to the patient session's `issueDetails`.
  - User receives acknowledgment:
    - `Maine aapki report/photo padh li hai aur doctor ki file mein add kar di hai.`

## LLM Provider Priority

- Text extraction and conversational replies:
  - Gemini first (`GEMINI_API_KEY`)
  - OpenAI fallback (`OPENAI_API_KEY`)
  - Heuristic fallback if no key is set
- Vision extraction:
  - Gemini first, OpenAI fallback

## Doctor Approval System

Doctor command format:

- `Approve [Token/ID] today`
- `Approve [Token/ID] tomorrow`

Behavior:

- Parses command in `doctor-approval.ts`.
- Resolves pending appointment by appointment ID or pending queue number.
- Updates status to:
  - `ApprovedToday` or `ApprovedTomorrow`
- Automatically sends WhatsApp update to patient:
  - Approved today: patient can come today.
  - Approved tomorrow: patient can come tomorrow.

## Daily Report Scheduler

- `scheduler.ts` runs every day at **1:45 PM IST**.
- Pulls today's `Booked` appointments.
- Generates local Excel file containing:
  - Queue Number
  - Name
  - Age
  - Issue Details

## Core Files

- `arogya-system-prompt.ts` - master behavior prompt + shared types
- `ai-agent.ts` - session memory + LLM extraction + booking trigger
- `tools.ts` - `book_appointment` and `check_queue_status` DB-backed tools
- `whatsapp.ts` - outbound sending + media download helpers
- `server.ts` - webhook entrypoint and communication loop
- `doctor-approval.ts` - pending approval command processor
- `scheduler.ts` - daily report cron
- `appointment-schema.sql` - database schema
