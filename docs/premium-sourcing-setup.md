# Premium sourcing (Source a product) — setup

Customers raise one premium service:

- **Source a product** (`/source-a-product`): Source Easy sources and procures a specific product (specs, quantity,
  target price, photos or a reference link) for ₹999 per request (GST included, currently ₹0). Staff start a normal
  sourcing request on the quote/order board. Supplier identity stays with the team; the customer never sees it on this
  request.

The homepage, top nav, customer portal (`/portal#/premium`) and the customer Android app (Home and Requests) all show
this service only. Raising a request needs a customer login.

**Find a supplier is retired.** Existing Find a supplier records stay on the staff board and are not deleted. The
old `/find-supplier` URL redirects to `/source-a-product`. The customer API refuses new Find a supplier requests
(410). In *Premium sourcing → Fees & payment* the Find a supplier tab is marked retired.

## Billing: Free or Paid (Source a product)

A **super admin** sets the mode in *Premium sourcing → Fees & payment → Source a product*:

- **Paid** (the configured mode): ₹999 per request, charged through the active payment gateway (Razorpay by default).
  Paid only becomes live when Razorpay keys are saved **and** a fee above ₹0 is switched on. If Paid is selected
  without keys, customers **stay on Free** so the form never breaks; the admin sees a warning. The page still shows
  ₹999, with the message “Payments opening soon — this request is free for now.”
- **Free**: logged-in customers submit a request with no payment step. It goes straight to the staff board (In review).

Existing free requests keep their free snapshot if you later switch to Paid.

## 1. Razorpay Payment Gateway (Paid mode)

### Enter the keys in the admin settings

Super admin → **Premium sourcing → Fees & payment → Payment gateway**, or **Settings → Integrations → Payment gateway
(Razorpay)**, which links to the same place.

Choose *Test* or *Live*, paste the **Key ID** (`rzp_test_…` or `rzp_live_…`), **Key Secret** and **Webhook secret**,
press **Test connection**, then **Save keys**. No restart is needed. Test connection creates a ₹1 (100 paise) Razorpay
order and does not charge a customer.

- Only the **super admin** can see or change the keys. The Marketplace Team can still manage fees and banners.
- Secrets are **encrypted at rest** (AES-256-GCM). The encryption key is derived from the server's `JWT_SECRET` with
  HKDF (separate label). After saving, the app only ever shows `Saved •••• last 4`, who saved them and when.
- Every save / test / removal / gateway switch is written to the `payment_gateway_audit` log (no secrets in it).
- **Keys saved here take priority over any env vars**; removing them falls back to the env vars (if any).
- If `JWT_SECRET` is ever changed, the saved keys can't be decrypted: the card says so and you simply enter them again.
- The **active gateway** selector defaults to Razorpay. Cashfree keys and code are kept if you ever need to switch back.

**Webhook URL** (Razorpay dashboard → Account & Settings → Webhooks). Enable events **payment.captured** and
**order.paid**:

```
https://sourceeasy.in/api/public/payments/razorpay/webhook
```

How payment works:
- The server computes the amount from the saved fee version (₹999 = 99900 paise) and creates the Razorpay order
  (`POST https://api.razorpay.com/v1/orders`). The browser or app never sends an amount; the form only echoes the total
  it showed, and a changed fee is refused (409) so nobody pays a price they did not see.
- Web: Razorpay Checkout.js. App: the phone browser opens
  `https://sourceeasy.in/pay/premium/checkout?g=razorpay&order=…&key=…&amount=…`, and the app re-checks when the
  customer comes back.
- A request counts as paid only after the server verifies the payment signature (`HMAC-SHA256` of
  `order_id|payment_id` with the Key Secret), then asks Razorpay (`GET /v1/orders/{id}`), sees `paid` and an amount
  that matches. This runs from the return page, from the app, from the webhook, and from the staff "Re-check payment"
  button. Webhooks are checked with `X-Razorpay-Signature` = hex(HMAC-SHA256(raw body, webhook secret)). Marking paid
  is idempotent. The request only goes to staff fulfilment after a verified payment.
- **Refunds are manual for now.** Return the money in the Razorpay dashboard, then mark the request refunded here.

Cashfree remains available as a secondary gateway (same encryption, Test button, and webhook at
`https://sourceeasy.in/api/public/payments/cashfree/webhook`) if the super admin switches the active gateway.

## 2. Fees (in the app, versioned)

*Premium sourcing → Fees & payment* is for the super admin and anyone with **Manage premium fees, banners and refunds**
(`sourcing.premium.manage`). The Marketplace Team has it by default.

- **Library fee** for Source a product is set to **₹999**, GST **0%**, so the customer total is ₹999. You can change
  these later (GST 0–28, express surcharge, on/off switch, optional per-category tiers, and the pitch text).
- Every save creates a new version. Each request stores the exact price snapshot it was charged.

**Promo banners**: *Premium sourcing → Banners*. Each has a desktop image (1600×400), an optional mobile image
(800×400), an optional link, start and end dates (IST), an order, and an active switch.

## 3. Email one-time code (new-customer registration)

New customers must confirm an email one-time code before they can sign up. Existing customers are never asked.
Configure SMTP in **Settings → Integrations → Email**. Until those details are saved and tested, the public sign-up
form stays hidden.

## 4. Checklist before going live with paid checkout

1. Super admin saves Razorpay **test** keys, presses **Test connection**, then later switches to **live** keys.
2. In the Razorpay dashboard, add the webhook URL above and enable **payment.captured** and **order.paid**.
3. Confirm *Fees & payment → Source a product* is Paid, fee ₹999 is enabled, and the warning about missing keys is gone.
4. Place a **test-mode** payment only (do not use live keys until you are ready). Confirm the request appears as Paid
   on the staff board and only then moves to fulfilment.
