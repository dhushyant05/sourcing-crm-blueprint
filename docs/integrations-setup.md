# Integrations (super admin settings)

**Settings → Integrations** (super admin only; everyone else gets 403) holds every outside service in one place, so nothing needs the server `.env` or a restart:

| Card | What it controls |
|---|---|
| **AI search** | OpenRouter key, endpoint, chat + embedding models, optional separate embeddings endpoint/key, limits. Includes the *AI search index* status (Indexed vs Published) and **Rebuild AI index**. |
| **Email sending** | Registration codes and customer notifications. Provider `smtp` (host, port, SSL/STARTTLS, user, password, from), `postmark` (server token, from) or `http` (https URL + key, from). **Send test email** to an address you type. |
| **Support email channel** | Team inbox email (PR #47): enabled, provider (`postmark`/`generic`), API token, inbound webhook secret (24+ chars), customer/supplier/notification addresses. The inbound webhook URL (`/api/email/inbound`) is shown read-only to paste into the provider. |
| **Mobile OTP / SMS** (later) | Enabled, provider `msg91` / `2factor` / `fast2sms` / `twilio`, key, template and sender IDs, Twilio SID/token/from. **Send test SMS**. |
| **Payment gateway (Cashfree)** | Unchanged (PR #58). The card links to Premium sourcing → Fees & payment. |

## How secrets are handled (same as the Cashfree keys)

- AES-256-GCM; the key is derived from `JWT_SECRET` with HKDF-SHA256 using its own label (`source-easy/integration-settings/v1`, different from the payment gateway's). Table `integration_settings`; every save/test/removal is recorded in `integration_audit` (field names and who/when, never values).
- Secrets are never returned by the API. The page shows "Saved •••• last4 · who · when". Leaving a secret blank keeps the saved value; **Remove** asks for confirmation (API: `DELETE …?confirm=1`).
- Saved settings **override** the server environment, field by field, and apply instantly. If nothing is saved, the environment variables (`OTP_EMAIL_PROVIDER`, `SMTP_*`, `EMAIL_*`, `OTP_SMS_*`, `OPENROUTER_*` …) keep working exactly as before. Removing the saved settings goes back to them.
- Rotating `JWT_SECRET` makes saved keys undecryptable: the card shows "Re-enter keys" and the environment fallback is used meanwhile.

## "Saved and tested" (email and SMS)

A half-typed email or SMS setup must never switch registration on. So **Email sending** and **Mobile OTP/SMS** go live only when they are enabled **and** the *saved* settings passed a test send. Editing any field invalidates the last test. Result: save the email settings, press *Send test email*, and registration by email code turns on by itself (`/api/portal/auth/register/status` → `email: true`); the same mailer then sends customer notifications. Mobile OTP additionally becomes part of registration only after its test SMS succeeds.

AI search and the support channel apply as soon as they are saved and enabled (AI also needs a key; the support channel needs its token and secret). *Test* is optional for those.

## API (super admin)

`GET /api/integrations`, `GET|PUT|DELETE /api/integrations/:provider`, `POST /api/integrations/:provider/test`, with `provider` = `ai_search` | `email` | `support_email` | `sms`. `PUT` body: `{ enabled, values: {…}, secrets: {…}, clear: ["fieldName"] }`; tests use the saved settings (`{ to }` for email/SMS).
