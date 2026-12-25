# Cutframe Architecture

Cutframe is a full-stack AI video clipping SaaS platform running natively on this Node.js + Express + React/Vite runtime with real Cloud SQL PostgreSQL persistence, Firebase Authentication, Supabase Storage, server-side Gemini AI analysis, and real FFmpeg video processing.

## Architecture Overview

- **Frontend (`/src`)**: React 19, TypeScript, Tailwind CSS v4 (dual light/dark themes), Framer Motion, Lucide icons, and Recharts (admin analytics).
  - Landing page (`LandingPage.tsx`)
  - Authentication dialog (`AuthModal.tsx`) backed by Firebase Authentication
  - Authenticated Studio Workspace (`Dashboard.tsx`, `UploadModal.tsx`, `ProjectDetail.tsx`)
  - Interactive Video Clip Editor (`ClipEditor.tsx`) with live preview, timeline trimming, caption styling, aspect-ratio reframing (`9:16`, `16:9`, `1:1`), and real MP4 export
  - Plans & Credits (`Dashboard.tsx`) and Admin Console (`AdminDashboard.tsx`)
- **Backend (`/server.ts` & `/server/*`)**: Express server hosting both the API and the Vite middleware in development (or compiled static bundle in production).
  - Authentication middleware (`src/middleware/auth.ts`) verifies Firebase ID tokens cryptographically on every protected route via `firebase-admin`.
  - Chunked resumable upload system (`POST /api/upload/init`, `/chunk`, `/complete`) plus direct upload endpoint (`POST /api/upload`). Chunks assemble transiently on scratch disk, validate via `ffprobe`, stream directly to the private **Supabase Storage** bucket (`videos`), and delete all temporary files immediately afterward.
  - Background job runner (`server/pipeline.ts`) executes real processing stages persisted in PostgreSQL:
    1. Download source video transiently from Supabase Storage
    2. `ffprobe` metadata inspection & `ffmpeg` audio extraction (16 kHz mono MP3)
    3. Gemini audio transcription (`gemini-3.5-transcribe` on `v1beta`)
    4. Gemini highlight detection & transparent 0–100 potential scoring (`gemini-helium` structured JSON output)
    5. Atomic credit deduction once the billable AI stage succeeds
    6. `ffmpeg` clip trimming, aspect-ratio reframing, and JPEG poster frame generation
    7. Upload generated clips and thumbnails to Supabase Storage (`users/{profileId}/projects/{projectId}/...`)
    8. Real `ffmpeg` export with burned-in ASS subtitles (`POST /api/clips/:id/export`) uploaded to Supabase Storage and streamed ZIP batch download (`GET /api/projects/:id/download-all`)
  - Time-limited **Supabase Storage signed URLs** guard every source video, clip preview, thumbnail, and MP4 export against unauthorized access.
- **Database (`/src/db/*`)**: Cloud SQL for PostgreSQL managed via Drizzle ORM (`src/db/schema.ts`).
  - UUID primary keys and foreign keys with cascading deletes where appropriate
  - Tables: `profiles`, `subscriptions`, `usage_credits`, `credit_transactions`, `projects`, `uploaded_videos`, `transcripts`, `clips`, `processing_jobs`
  - Strict ownership scoping enforced on every query and mutation (`profileId` matched to the verified Firebase UID).

## Required Storage Configuration

- **Supabase Storage**: Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and `SUPABASE_BUCKET` (private bucket named `videos`).
- **Payments (disabled by default)**: No payment provider credentials are required or listed in `.env.example`. Online checkout and paid subscriptions remain disabled (HTTP 503 on checkout endpoints) until a supported payment provider is configured.
