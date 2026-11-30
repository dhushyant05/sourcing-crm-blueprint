# Premium sourcing (Find a supplier and Source a product) — setup

Customers raise two distinct premium services, both currently free:

- **Find a supplier** (`/find-supplier`): a supplier or manufacturer contact match. Staff check the supplier library or
  find a new supplier, then share details with the customer. India staff still never see supplier identity; only the
  Marketplace Team, China staff and the super admin do. The customer sees supplier details only after staff share them.
- **Source a product** (`/source-a-product`): Source Easy sources and procures a specific product (specs, quantity,
  target price, photos or a reference link). Staff start a normal sourcing request on the quote/order board. Supplier
  identity is not shared on the premium request itself.

Both are linked side by side under "How Source Easy works" on the homepage, in the top nav, the customer portal
(`/portal#/premium`) and the customer Android app (Home and Requests). Staff work them on **Premium sourcing**, with a
service filter. Raising a request needs a customer login. Existing requests created before the split are Find a supplier.

## Billing: Free or Paid (per service)

A **super admin** sets the mode for each service in *Premium sourcing → Fees & payment*, using the Find a supplier /
Source a product tabs:

- **Free** (the default): logged-in customers submit a request with no payment step and no Cashfree keys. It goes
  straight to the staff board (In review). Staff fulfil it from the supplier library or by sourcing a new supplier; there
  is no top-up. Customers see “Free for a limited time”.
- **Paid**: the existing Cashfree flow (library fee upfront, optional new-sourcing top-up). Paid only becomes live when
  Cashfree keys are saved **and** a fee above ₹0 is switched on. If Paid is selected without keys, customers **stay on
  Free** so the form never breaks; the admin sees a warning.

Existing free requests keep their free snapshot if you later switch to Paid. Switching one service to Paid does not
change the other.

## 1. Cashfree Payment Gateway (Paid mode)

### Recommended: enter the keys in the admin settings

Super admin → **Premium sourcing → Fees & payment → Payment gateway (Cashfree)**: choose *Sandbox* or *Production*,
paste the App ID and Secret Key (and a webhook secret only if Cashfree gave you a separate one), press **Test connection**,
then **Save keys**. No restart is needed.

- Only the **super admin** can see or change the keys. The Marketplace Team can still manage fees and banners.
- Secrets are **encrypted at rest** (AES-256-GCM). The encryption key is derived from the server's `JWT_SECRET` with HKDF
  (separate label), so no extra setting is needed. After saving, the app only ever shows `•••• last 4`, who saved them and when.
- Every save / test / removal is written to the `payment_gateway_audit` log (no secrets in it).
- **Keys saved here take priority over the env vars below**; removing them falls back to the env vars (if any).
- If `JWT_SECRET` is ever changed, the saved keys can't be decrypted: the card says so and you simply enter them again.
- Test connection calls Cashfree's order lookup for a non-existent order — harmless, nothing is created or charged.

### Alternative: server environment

Add to `/opt/sourceeasy/infra/server1-twenty/.env` (never commit it), then `docker compose up -d api`:

| Variable | Value |
|---|---|
| `CASHFREE_ENV` | `sandbox` for testing, `production` for live money |
| `CASHFREE_APP_ID` | Cashfree dashboard → Developers → API keys → App ID |
| `CASHFREE_SECRET_KEY` | Secret key from the same page |
| `CASHFREE_WEBHOOK_SECRET` | Optional. Cashfree signs webhooks with the secret key, so leave empty unless Cashfree gives you a separate one |
| `CASHFREE_API_VERSION` | Optional, default `2025-01-01` |

**Webhook URL** (Cashfree dashboard → Developers → Webhooks → Payment Gateway, events *Payment success / failed / user dropped*):

```
https://sourceeasy.in/api/public/payments/cashfree/webhook
```

How payment works:
- The server computes the amount from the saved fee version and creates the Cashfree order (`POST /pg/orders`). The browser or app never sends an amount; the form only echoes the total it showed, and a changed fee is refused (409) so nobody pays a price they did not see.
- Web: Cashfree JS checkout (`sdk.cashfree.com/js/v3`). App: the phone browser opens `https://sourceeasy.in/pay/premium/checkout`, and the app re-checks when the customer comes back.
- A request counts as paid only after the server asks Cashfree (`GET /pg/orders/{id}`), sees `PAID` and an amount that matches. This runs from the return page, from the app, from the webhook, and from the staff "Re-check payment" button. Webhooks are checked with `x-webhook-signature` = base64(HMAC-SHA256(timestamp + raw body)) and refused after 15 minutes. Marking paid is idempotent.
- Refunds (admins only): **Mark refunded** (money returned outside Cashfree) or **Refund via Cashfree** (`POST /pg/orders/{id}/refunds`).

## 2. Fees (in the app, versioned)

*Premium sourcing → Fees & payment* is for the super admin and anyone with **Manage premium fees, banners and refunds** (`sourcing.premium.manage`). The Marketplace Team has it by default.

- **Library fee**: charged upfront, plus GST.
- **New-sourcing fee**: the total for a newly sourced supplier. If staff mark a request *Sourcing*, the difference (plus GST) becomes a top-up. The customer pays it before the supplier is shared, or an admin can waive it.
- **Express surcharge**, **GST %** (0–28), INR only, on/off switch, optional per-category tiers, and the pitch text.
- Every save creates a new version. Each request stores the exact price snapshot it was charged.

**Promo banners**: *Premium sourcing → Banners*. Each has a desktop image (1600×400), an optional mobile image (800×400), an optional link, start and end dates (IST), an order, and an active switch.

## 3. Who sees what

| Role | Customer identity and contacts | Supplier identity | Share with customer |
|---|---|---|---|
| Super admin, Marketplace Team | yes | yes | yes |
| India staff and admin | yes | **no** | yes |
| China staff and admin | **no** (masked) | yes (adds supplier details) | no |
| Customer | own requests only | only after it is shared | — |

Statuses: (Free) In review → Found in library / Sourcing → Supplier shared → Closed; (Paid) Awaiting payment → Paid → In review → Found in library / Sourcing → Supplier shared → Closed, plus Refunded and Cancelled.

## 4. New-customer registration (email one-time code)

Only **new** customers verify with a code, once, at registration. Existing customers keep signing in with their mobile number (or verified email) and password; no OTP anywhere else. The app keeps customers signed in with a long-lived app session (`PORTAL_APP_TTL`, default 180 days), renewed on every start and revoked on sign-out or a password change.

Registration stays **hidden** (the existing "request a login" flow is shown) until an email provider works.

| Variable | Notes |
|---|---|
| `OTP_EMAIL_PROVIDER` | `smtp`, `postmark` or `http` (empty = off) |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `SMTP_FROM` | e.g. Gmail: `smtp.gmail.com`, `465`, the address, a **Google App Password**, `Source Easy <you@gmail.com>`. Zoho: `smtp.zoho.in` |
| `EMAIL_API_TOKEN` + `EMAIL_NOTIFY_FROM` | for `postmark` |
| `NOTIFY_EMAIL_API_URL` `NOTIFY_EMAIL_API_KEY` `NOTIFY_EMAIL_FROM` | for `http` (JSON POST `{from,to,subject,html,text}`) |
| `OTP_ORGANIZATION` | Name in the email (default "Source Easy") |
| `OTP_SIZE` `OTP_VALIDITY_PERIOD_MINUTES` `OTP_RESEND_COOLDOWN_SECONDS` `OTP_PER_IP_PER_HOUR` | defaults 6 / 5 / 30 / 20 |

The mobile number is collected at registration but not verified yet. **Mobile OTP later**: set `MOBILE_OTP_ENABLED=true` and choose one of these providers in `OTP_SMS_PROVIDER`:

- `msg91`: `OTP_SMS_API_KEY` (authkey) + `OTP_SMS_TEMPLATE_ID` (DLT-approved OTP template)
- `2factor`: `OTP_SMS_API_KEY` (+ optional template name in `OTP_SMS_TEMPLATE_ID`)
- `fast2sms`: `OTP_SMS_API_KEY` (OTP route)
- `twilio`: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`

Indian SMS needs DLT registration (entity + OTP template) with the provider.

### Credit: otp-service

The one-time-code design is a native TypeScript port that closely follows
[sauravhathi/otp-service](https://github.com/sauravhathi/otp-service) by Saurav Hathi (**MIT License**).

| otp-service | Source Easy port |
|---|---|
| `OTP_SIZE` digits (default 6, numeric) | same env name and default |
| `OTP_VALIDITY_PERIOD_MINUTES` (default 5) | same |
| `MAX_ATTEMPTS` = 3 generates per window | same (3 per validity window) |
| Code deleted after a successful verify | same (single use) |
| `POST /otp/generate {email}` → `{message:'OTP is generated and sent to your email'}` | `POST /api/portal/auth/register/otp/generate {email}` → same message |
| `POST /otp/verify {email, otp}` → `{message:'OTP is verified'}`; errors `{error}` | `POST /api/portal/auth/register/otp/verify` → same message, plus a short-lived signed ticket used by `/register` |
| HTML email: header with the organisation, big code, validity line, footer | same layout and wording, plus a plain-text part |
| nodemailer + Gmail (`GMAIL_USER`/`GMAIL_PASS`) | nodemailer SMTP (`SMTP_*`, works with Gmail App Passwords), or Postmark / HTTP |
| MongoDB storage, `Math.random` | Redis with TTL, `crypto.randomInt`, codes stored as HMAC hashes |
| — | Extra hardening: 30 s resend cooldown, lock after 5 wrong guesses, per-IP limits, codes tied to purpose and channel |

The MIT licence text is kept in the upstream repository. This port reproduces its design and API shape, not its code files.
