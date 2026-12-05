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

- **In-app inbox** (`customer_notifications`) — always on. Portal: bell with unread count (live over the portal SSE `notification` event, 60 s polling fallback). Customer app: Inbox tab list + nav badge, phone notification for each new alert while the app is running (not repeated, backlog at sign-in never rings).
- **Email** — queued in `notification_outbox`; sent only when SMTP is configured in Settings → Integrations, and only if the customer keeps the email preference on (default on). Otherwise rows are `SKIPPED not_configured`.
- **Push (FCM)** — uses the customer Firebase service account from env, or falls back to the super admin's Firebase project (Settings → Push notifications). The APK also needs the customer app's `google-services.json` at build time; without it the app relies on the in-app inbox + local notifications.
- Deep links: `target_kind` / `target_id` on every row → `#/r/<id>`, `#/s/<id>`, `#/premium/<id>`, `#/support`; the app opens the same screens.

## Manufacturer details reveal

Lead page → **Manufacturer details for the customer** card (below the lead info, above Quotes).
- Off by default. Only the super admin and the Marketplace Team can switch it on, change it or revoke it; India staff see "shared / not shared" only, China staff do not see the card.
- Pick the supplier (from suppliers quoted on this lead; the accepted one is marked) and tick fields: name, contact, phone, WeChat, city, region, plus optional email / address / website / note. A snapshot of exactly those fields is shared.
- Every share / update / revoke is in the audit list on the card (`lead_manufacturer_share_audit`).
- The customer sees a "Manufacturer details" card on the request in the portal and the app (and on a Source a product request linked to the lead). It never appears in public catalog/search APIs.

## Marketplace Team visibility

Marketplace Team users keep catalog tools and now get read-only access to leads, quotes, orders, shipping, customers and suppliers (customer + supplier details). All operational writes stay blocked (server allowlist: GET/HEAD plus the manufacturer-share toggle). China roles still never see customer identity or customer prices; India roles still never see supplier identity.
