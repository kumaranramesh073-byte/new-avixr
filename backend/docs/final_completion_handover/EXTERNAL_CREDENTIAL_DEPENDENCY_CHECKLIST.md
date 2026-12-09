# EXTERNAL CREDENTIAL DEPENDENCY CHECKLIST
All non-credential backend code is complete. External activation requires company-supplied credentials in `.env.staging`:
- `STAGING_DATABASE_URL` password (`qjseqibigvwicjsqpkvn`) for migrations `001`–`021`, live 2-org RLS, GDPR export/delete
- `GROQ_API_KEY`, `OPENAI_API_KEY` (LLM, STT/TTS, postponed 50-scenario benchmark)
- `ALPHA_VANTAGE_API_KEY`, `FINNHUB_API_KEY`
- `SNOWFLAKE_*`, `BIGQUERY_*`, `AZURE_*`, `GOOGLE_CLIENT_*`
- `RAZORPAY_KEY_ID` (`rzp_test_*`), `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
- `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` (and optional future email/SMS/WhatsApp keys if policy changes)
- `E2E_TEST_EMAIL`, `E2E_TEST_PASSWORD`
