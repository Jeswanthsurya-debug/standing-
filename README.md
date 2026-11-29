# standing-
# Standing

**Know where you stand.** A passwordless credit-position tracker for India. Sign in with an emailed code, see your estimated 300–900 score, what's dragging it down, and your next three moves. Then ask an AI advisor anything about your numbers.

> Educational estimate. Not an official bureau score and not a loan offer.

🎥 **Demo:** _add your YouTube link_ · 🌐 **Live:** _add your deployed link_

## Why
People get rejected for loans without knowing why. Standing explains it in plain numbers and tells you what to fix first.

## Features
- **Continue with Google.** Real Google account sign-in with profile photo and a welcome pop-up; data saved per account
- **Demo sign-in.** Enter an email and go. No verification step, so use it for demos only
- **Guest demo.** Try it instantly with sample data, nothing saved
- **Score engine.** 5 weighted factors: payment history, card utilization, debt load, credit age, recent inquiries
- **Plain-English next moves.** Your three biggest score drags, with the fix for each
- **Safe EMI.** How much new EMI you can take on without overstretching
- **AI advisor.** Answers using your own numbers (Claude or Gemini)
- **Loan check.** Enter an amount, tenure and rate: EMI, debt-to-income after the loan, a plain verdict, and the most you can safely borrow
- **Feedback.** Star rating + comment saved to the database; the owner reads it at `/api/admin/feedback`
- **Saved profiles.** Signed-in users come back to their data

## Security
Demo sign-in does not verify email ownership, so anyone can open any email's saved data. For real users, enable Continue with Google (set `GOOGLE_CLIENT_ID`), which verifies the account.

- Codes generated with `crypto.randomInt`, stored only as HMAC hashes
- Rate limits per email and per IP; AI advisor limited per user
- Signed, `HttpOnly`, `SameSite=Lax` session cookie (`Secure` in production)
- Server-side validation and scoring; secrets only in `.env`

## Stack
Node.js · Express · vanilla JS · Resend / SMTP for email · Anthropic or Gemini API

## Run locally
```bash
git clone https://github.com/<you>/standing-credit.git
cd standing-credit
npm install
cp .env.example .env     # add keys (all optional for local dev)
npm start                # http://localhost:3000
```
No email key? Dev mode prints the sign-in code in your terminal.

## Environment
| Variable | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID` | Enables Continue with Google (OAuth client ID) |
| `RESEND_API_KEY` | Sends the sign-in email (easiest option) |
| `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` | Powers the AI advisor |
| `SESSION_SECRET` | Required in production (random 32+ bytes) |
| `SMTP_*` | Alternative to Resend |

## Deploy
Render or Railway: build `npm install`, start `npm start`, add the env vars, set `NODE_ENV=production`. `data/db.json` is a simple file store, so attach a persistent disk or move to Postgres.

## Deploy on Google Cloud Run
```bash
gcloud run deploy standing --source . --region asia-south1 --allow-unauthenticated \
  --set-env-vars NODE_ENV=production,SESSION_SECRET=<random>,RESEND_API_KEY=<key>,GEMINI_API_KEY=<key>
```
Saved data lives in **Firestore** (permanent, any device, any country). One-time setup:
```bash
gcloud services enable firestore.googleapis.com run.googleapis.com
gcloud firestore databases create --location=asia-south1
```
Add `USE_FIRESTORE=true,ADMIN_EMAIL=<you>` to the env vars. If Cloud Run reports a permission error, grant its service account the `roles/datastore.user` role.

## Roadmap
Loan-approval check · 90-day improvement tracker · Postgres storage

## Built with
Built in two days for Meet the Builders 2026, using Claude Code.
