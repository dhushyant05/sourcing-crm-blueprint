# Own email for Source Easy (Zoho Mail India · Google)

Source Easy has its own inbox (**Mail** in the staff web app and the staff Android app, *More → Mail*).
Your @sourceeasy.in mail is hosted by **Zoho Mail (India)**, the default. **Google (Gmail / Workspace)** is supported as a
second option. Source Easy connects to each mailbox with IMAP (reading) and SMTP (sending) using an **app password**.
Nothing is self-hosted, and no mail server runs on our VPS.

What you get:

- Inbox, Sent, Drafts, Archive, Spam and Trash, plus Starred. Threads, read/unread, search, star.
- Compose, reply, reply-all and forward with a rich-text editor (web). Attachments up to 10 MB each and 20 MB per message.
- A signature per user (web: Mail → **Signature**). It is added to new messages and replies on web and phone.
- Customer mail is matched to the customer and their leads by the sender's address.
  - The assigned staff member, the Marketplace Team and the super admin get an in-app alert.
  - Staff reply from the app, and the reply goes out from the mailbox address.
- Approving a registration or resetting a customer password has a **Send by email** button.
  - It sends the login details from the notification mailbox (default `support@`), and only when you click it.
  - The password is never logged or kept in our database. See *Caveats* below.
- Customer notification emails (quotes, orders, …) use the same mailbox.
- Received HTML is sanitized, and remote images are blocked until you click **Show images**. Likely spam is flagged.
- Bounces mark the sent message **Bounced**.
- Privacy:
  - **Personal mailboxes** are private: not even the super admin can read them.
  - Shared mailboxes are limited by role.
  - **China roles never see customer mail**: customer mail sent to a China mailbox is re-routed to the India catch-all.
- Disabled-safe: until you set it up, Mail just shows a setup prompt.

---

## 0. Quick start: your existing Gmail account (no DNS changes)

You can start today with an existing Gmail address, for example the company's `…@gmail.com`, and move to Zoho @sourceeasy.in later.

1. **Google**:
   - Turn on 2-Step Verification for the account (https://myaccount.google.com/security).
   - Create an App Password at https://myaccount.google.com/apppasswords (name it "Source Easy").
   - Check that IMAP is enabled in Gmail: Settings → *Forwarding and POP/IMAP*.
2. **Source Easy → Settings → Integrations → Mail server (own email)**: switch it **on** and save. Leave the domain as `sourceeasy.in`. If you added a login first and Test said “signed in” but the inbox stayed empty, Mail was still off — open Settings → Mailboxes and click **Turn Mail on**, or press Test again after this update (a successful Test now turns Mail on when a mailbox is already connected).
3. **Settings → Mailboxes → Add login**:
   - Provider **Google (Gmail / Workspace)**.
   - Enter the Gmail address and paste the App Password. Spaces don't matter, and only you type it: nobody else stores it.
   - Keep **"Also add it as a shared India inbox and use it to send login details and customer emails"** ticked → **Save** → **Test**.
4. That's it:
   - Customer mail sent to the Gmail address shows up in **Mail** (shared with India staff, the Marketplace Team and the super admin).
   - **Send by email** (login details) and customer notifications go out as **"Source Easy" <the Gmail address>**.
   - Replies come back to the same address (Reply-To).
   - Gmail keeps its own copy in *Sent Mail*.
5. Limits: a free Gmail account can send to about **500 recipients a day**.

**Switching to Zoho later:**

1. Set up Zoho (section 1) and add the Zoho login and mailboxes in Settings → Mailboxes.
2. In **Settings → Mailboxes → "Send login details and customer emails from"**, pick the Zoho mailbox, e.g. `support@sourceeasy.in`.
3. Keep the Gmail mailbox as long as customers still write to it, then switch it off.

---

## 1. Zoho Mail (India) — recommended for @sourceeasy.in

### 1.1 Choose a plan (prices seen on zoho.com/en-in, 6 Dec 2026, per user/month, billed annually)

| Plan | Price | IMAP/SMTP for Source Easy |
|---|---|---|
| Forever Free (up to 5 users) | ₹0 | **No.** The free plan has no IMAP/POP, so Source Easy can't connect |
| Mail Lite 5 GB | ₹59 | Yes |
| Mail Lite 10 GB | ₹75 | Yes |
| Workplace Standard | ₹99 | Yes |
| Mail Premium | ₹199 | Yes |
| Workplace Professional | ₹399 | Yes |

**Mail Lite** is enough. Prices can change, so check https://www.zoho.com/en-in/mail/zohomail-pricing.html before you buy.

Paying for fewer users:

- Make **one** licensed user, e.g. `support@sourceeasy.in`.
- Add `sourcing@`, `sales@` and personal addresses as **aliases** of that user (aliases are free).
- Source Easy files each message into the right mailbox by the address it was sent to, and replies go out *from* that alias.
- Anyone who wants mail that only they can read at Zoho needs their own licensed user.

### 1.2 Sign up and verify the domain

1. Go to https://www.zoho.com/en-in/mail/, choose the plan and sign up with **sourceeasy.in** ("I own a domain").
2. Zoho shows a **TXT verification** record (`zoho-verification=zb…`). Add it at GoDaddy (section 3) and click **Verify** in Zoho.
3. Create the users (`support@…`, and personal users if wanted) and aliases in the **Admin Console** → *Users*.
4. *Optional* catch-all: Admin Console → *Domains* → sourceeasy.in → **Catch-all address** → `support@sourceeasy.in`. Source Easy also treats `support@` as its catch-all.

### 1.3 Turn on IMAP and make an app password (for each licensed user)

1. Sign in to https://mail.zoho.in as that user → **Settings → Mail Accounts → IMAP** → enable **IMAP Access**. SMTP is on by default.
2. Make an app password:
   - Go to https://accounts.zoho.in → **Security → App Passwords** → *Generate New Password*.
   - Name it "Source Easy" and copy the password.
   - If two-factor sign-in is on (recommended), Zoho requires an app password.
3. Servers (already preset in Source Easy):
   - IMAP `imap.zoho.in:993` SSL
   - SMTP `smtp.zoho.in:465` SSL (or `587` STARTTLS)

### 1.4 Connect in Source Easy (super admin)

1. **Settings → Integrations → Mail server (own email)**.
   - Domain: `sourceeasy.in`.
   - The sending mailbox is chosen in Settings → Mailboxes → *Send login details and customer emails from*. **Automatic** means `support@<domain>`, then the shared catch-all, then the first shared India mailbox.
   - Optional: From name, poll seconds (default 60) and days to import at first sync (default 30).
   - Switch it **on** and save.
2. **Settings → Mailboxes → Add login**: Provider **Zoho Mail (India)**, the full address, and the app password → **Save**, then **Test**.
   - Test signs in to IMAP and SMTP and sends nothing.
3. **Add support@, sourcing@, sales@** creates the three shared India mailboxes (support@ is the catch-all) linked to that login. Adjust roles under **Edit**.
4. Personal mailboxes: **Add mailbox**.
   - Address `priya@sourceeasy.in`, type **Personal**, owner Priya.
   - Login: her own Zoho login, or the shared login if it is an alias.
5. Mail starts arriving within about a minute. The first sync imports the last 30 days (up to 300 per folder) without alerts.

### 1.5 Customer notification emails

**Settings → Integrations → Email sending** has **Zoho Mail (India)** and **Google** presets. You don't need it once Mail is set up. The priority is:

1. the notification mailbox (when Mail is on and that mailbox has a login);
2. Email sending;
3. server environment settings.

---

## 2. Google (Gmail / Google Workspace) — second option

1. Turn on **2-Step Verification** for the Google account: https://myaccount.google.com/security
2. Create an **App Password** at https://myaccount.google.com/apppasswords (name it "Source Easy"). Google shows 16 letters; spaces don't matter.
3. Gmail settings → **See all settings → Forwarding and POP/IMAP** → make sure **IMAP** is enabled.
4. In Source Easy, go to **Settings → Mailboxes → Add login** and pick provider **Google (Gmail / Workspace)**.
   - Servers: `imap.gmail.com:993` SSL and `smtp.gmail.com:465` SSL (587 STARTTLS for Email sending).
5. Notes:
   - Gmail saves sent mail to *[Gmail]/Sent Mail* by itself, so Source Easy doesn't add a second copy.
   - Archive moves mail to *All Mail*, which Source Easy does not sync. Archived mail stays visible in Source Easy, but mail you archive in Gmail itself leaves the Source Easy inbox.
   - Sending limits: about **500 recipients/day** for a free Gmail account and about **2,000/day** for Workspace.
   - Workspace admins may have to allow app passwords.
   - Using Google for @sourceeasy.in means Google Workspace MX records instead of Zoho's. Don't mix MX records.

---

## 3. GoDaddy DNS for Zoho (sourceeasy.in)

What DNS looks like now (checked 6 Dec 2026 with public DNS; nothing was changed):

| Record | Current value |
|---|---|
| NS | ns69.domaincontrol.com, ns70.domaincontrol.com (GoDaddy) |
| A `@` | 45.129.87.12 (keep) |
| MX `@` | **none**: the domain receives no mail today, so adding Zoho MX breaks nothing |
| TXT `@` (SPF) | **none** |
| `_dmarc` | `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc_rua@onsecureserver.net;` (GoDaddy default) |
| DKIM | none found |

Add these at GoDaddy (**My Products → sourceeasy.in → DNS → Add New Record**). Copy the exact verification and DKIM values from the Zoho console.

| Type | Name | Value | Priority | TTL |
|---|---|---|---|---|
| TXT | `@` | `zoho-verification=zb……` (from Zoho → Domains → Verify) | — | 1 hour |
| MX | `@` | `mx.zoho.in` | 10 | 1 hour |
| MX | `@` | `mx2.zoho.in` | 20 | 1 hour |
| MX | `@` | `mx3.zoho.in` | 50 | 1 hour |
| TXT | `@` | `v=spf1 include:zoho.in ~all` | — | 1 hour |
| TXT | `<selector>._domainkey` (e.g. `zmail._domainkey`) | the DKIM key Zoho shows (Admin Console → Domains → sourceeasy.in → **DKIM** → Add selector) | — | 1 hour |
| TXT | `_dmarc` | keep the existing one, **or** replace it with `v=DMARC1; p=quarantine; rua=mailto:dmarc@sourceeasy.in` | — | 1 hour |

- Keep exactly **one** SPF record. If Google will also send for the domain, use `v=spf1 include:zoho.in include:_spf.google.com ~all`.
- After adding DKIM, click **Verify** in Zoho's DKIM page and turn the selector on.
- Leave the A record and the other existing records alone.

---

## 4. Caveats

- **The login-password email stays in the mailbox's Sent folder at Zoho/Google.** That is inherent to email.
  - Source Easy never stores or logs the password: its own copy is redacted.
  - Customers are asked to change the password at first sign-in. If you prefer, delete that message from Sent at Zoho.
- **Drafts** are kept in Source Easy only; they are not synced to Zoho/Google Drafts.
- The phone app shows messages as **plain text**. The web app shows sanitized HTML.
- Attachments you upload are limited to photos, PDF, Word and Excel: 10 MB each and 20 MB per message.
- New mail is checked about every 60 seconds (adjustable). **Check for new mail** syncs at once.
- The older "Support email (inbound)" card, based on an inbound webhook, is still in Integrations for saved setups. The new Mail feature doesn't use it.
