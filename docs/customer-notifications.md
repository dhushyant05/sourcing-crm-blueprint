# Customer notifications, dashboard and manufacturer reveal

## Who is told what

| Event | Customer | Staff |
|---|---|---|
| Source a product payment confirmed (webhook or return check, once per payment) | In-app receipt (`PREMIUM_RECEIPT`, amount + payment id) · email receipt when SMTP is set · push when Firebase is set | Bell + staff app + push: super admin, Marketplace Team, the assigned staff member, the lead's India owner (`PREMIUM_PAID`). China staff are never told. |
| Free Source a product request submitted | In-app confirmation (`PREMIUM_RECEIVED`) | Same staff list (`PREMIUM_NEW`, "New Source a product request") |
| Customer quote sent / re-sent | `QUOTE_READY` → opens the request | — |
| Quote reverted for revision | `QUOTE_REOPENED` | — |
| Order confirmed / production in progress / ready to ship / cancelled | `ORDER_CONFIRMED` / `ORDER_UPDATE` / `ORDER_CANCELLED` | — |
| Shipment booked … out for delivery / shipped / delivered | `ORDER_UPDATE` / `SHIPPED` / `DELIVERED` | — |
| Request closed | `REQUEST_CLOSED` | — |
| Shipping request needs info / freight quote / status | existing shipping templates, now deep-linked | — |
| Support reply from staff (not internal notes) | `SUPPORT_REPLY` (at most one per conversation per 15 min) | — |
| Manufacturer details shared | `MANUFACTURER_SHARED` (first share only, not re-saves) | — |

Only events visible to the customer (`vis = ALL`) notify; prices, payments to suppliers, notes and supplier identity never enter a notification.

## Channels

- **In-app inbox** (`customer_notifications`) — always on. Portal: bell with unread count (live over the portal SSE `notification` event, 60 s polling fallback). Customer app: Inbox tab list + nav badge, phone notification for each new alert while the app is running or, via the background check below, while it is closed (not repeated, backlog at sign-in never rings).
- **Email** — queued in `notification_outbox`; sent only when SMTP is configured in Settings → Integrations, and only if the customer keeps the email preference on (default on). Otherwise rows are `SKIPPED not_configured`.
- **Phone alerts without Firebase (customer app)** — Android WorkManager runs a check about every 15 minutes (the OS minimum) while the phone is online (battery not critically low). It reads the customer session token from the app's encrypted storage and calls `GET /api/portal/notifications/poll?since=<cursor>` (scoped by the authenticated customer login only): unread alerts newer than the cursor (max 10), the customer's own "App notifications" choice (`push`) and the next cursor (server clock). Rules:
  - First run after sign-in / app start only stores the cursor: the backlog never rings. The cursor persists and advances even when alerts are switched off, so turning them on later never rings old ones.
  - Each new alert rings once (ids already shown by the open app or an earlier run are remembered, shared with the in-app centre); at most 3 notifications per run, the rest become one "N more updates" summary. Tapping one opens the matching screen through the same deep link (`kind:id`).
  - No ring when "App notifications" is off, when Firebase push is registered (it already draws them), when signed out, or when the phone blocks notifications.
  - An expired/revoked session (401) stops the job quietly until the next sign-in / app start; server errors and being offline are retried at the next run, never in a loop. A pending forced password change (403) is skipped. The job renews the 180-day app session about weekly so a customer who mostly relies on alerts stays signed in.
  - Started on sign-in and on every app start with a saved session, cancelled on sign-out (cursor / halt state wiped). WorkManager keeps the schedule across reboots and app updates.
  - Limits: delivery can lag up to about 15 minutes, and some phones (Xiaomi, Vivo, Oppo, Realme, Samsung battery saver) pause background apps; Alerts settings in the app explain how to allow background activity. Android 13+ asks for the notification permission once, after a short explanation. Instant delivery when the app is closed needs Firebase.
- **Push (FCM)** — optional and unchanged: uses the customer Firebase service account from env, or falls back to the super admin's Firebase project (Settings → Push notifications). The APK also needs the customer app's `google-services.json` at build time; without it (the current state) nothing Firebase-related runs and the background check above is what draws phone alerts.
- Deep links: `target_kind` / `target_id` on every row → `#/r/<id>`, `#/s/<id>`, `#/premium/<id>`, `#/support`; the app opens the same screens.

## Manufacturer details reveal

Lead page → **Manufacturer details for the customer** card (below the lead info, above Quotes).
- Off by default. Only the super admin and the Marketplace Team can switch it on, change it or revoke it; India staff see "shared / not shared" only, China staff do not see the card.
- Pick the supplier (from suppliers quoted on this lead; the accepted one is marked) and tick fields: name, contact, phone, WeChat, city, region, plus optional email / address / website / note. A snapshot of exactly those fields is shared.
- Every share / update / revoke is in the audit list on the card (`lead_manufacturer_share_audit`).
- The customer sees a "Manufacturer details" card on the request in the portal and the app (and on a Source a product request linked to the lead). It never appears in public catalog/search APIs.

## Marketplace Team visibility

Marketplace Team users keep catalog tools and now get read-only access to leads, quotes, orders, shipping, customers and suppliers (customer + supplier details). All operational writes stay blocked (server allowlist: GET/HEAD plus the manufacturer-share toggle). China roles still never see customer identity or customer prices; India roles still never see supplier identity.

## Quotation PDF

The customer quotation PDF (portal / app `pdfUrl`, the shareable bearer link and the staff preview `GET /api/quotes/:qid/pdf`) is rendered on every request, never stored, so it always reflects the current share state. It contains: Source Easy logo, header/footer with "Page X of Y"; quote no., date, validity, customer, requested quantity; the product (name, photos, description, category, MOQ, lead time, HS code and specs when the product is linked to the request); line items, shipping, GST and total in INR; shipping terms; terms & notes; and a Source Easy contact block with the account manager.

- **Manufacturer details** are drawn only when sharing is ON for the lead, and only the ticked fields. With sharing off there is no supplier heading or hint. Turning sharing off (or changing the fields) takes effect on the next render, including links already issued.
- Staff preview: super admin and Marketplace Team see the supplier block (when shared); other India roles never do; China roles get 403 (no customer identity or prices).
- Chinese text uses the bundled Noto Sans SC (OFL, `server/assets`), ₹ uses Noto Sans. Photos are converted to JPEG with sharp (webp/png/jpeg); unreadable images are skipped.
