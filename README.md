# CAP Brokerage

A small trading website for the family's virtual brokerage. The kids sign in
with Google and can buy and sell real stocks, ETFs, mutual funds and indexes at
the current market price, see their holdings and gains, and look at their
activity. Parents can trade in any account, add or withdraw cash, fix mistakes,
and manage who can sign in.

- **Firestore is the source of truth.** Every trade, transfer, correction and
  stock split is recorded as a transaction there, and each account's balances
  are updated in the same atomic step.
- **The "CAP Brokerage" Google Sheet gets a read-only copy** (People,
  Transactions, Holdings tabs), rewritten after every change, so you can
  always see everything in Sheets. The original per-child tabs are never
  changed; their holdings can be imported once.
- Runs on Google Cloud Run + Firestore. At family scale it stays inside the
  free tiers.
- Prices come from Yahoo Finance and may be delayed.

---

## How the data works

Each account (Connor, Alex, Pavel, ...) has a history of transactions:

| Type | Meaning |
|---|---|
| `DEPOSIT` / `WITHDRAWAL` | A parent added or took out cash |
| `BUY` / `SELL` | Cash ↔ shares at the current price |
| `OPENING` | Starting shares imported from the old spreadsheet (amount = cost basis) |
| `SPLIT` | A stock split, recorded automatically: shares added, cost unchanged |
| `ADJUST` | A parent's correction (cash, shares and/or cost basis) with a required note |
| `DIVIDEND` | Cash paid by a holding — a dividend, bond-fund interest or a capital gains distribution — recorded automatically |

- **Cash** earns no interest.
- **Cost basis** uses the average-cost method, like most brokerages do for funds.
- **Total gain** = current value − money added. Money added means deposits −
  withdrawals + imported starting shares + corrections, so corrections never
  look like gains or losses.
- **Stock splits**: the app checks Yahoo's split history for everything an
  account holds and, the first time it sees a split that happened while the
  account held the stock, records a `SPLIT` transaction for the extra shares.
  It's in the history and the spreadsheet copy like anything else, and the
  value chart doesn't show a fake drop on the split date.
- **Dividends and interest**: the app checks Yahoo's payment history for
  everything an account holds or has held, and pays each dividend, bond-fund
  interest payment and capital gains distribution into **cash** (they are not
  reinvested). Shares count if they were held at the end of the day before the
  ex-dividend date, like at a real brokerage. Yahoo doesn't give the payment
  date, so the payment is recorded on the ex-dividend date. Each payment is a
  `DIVIDEND` transaction showing the shares and the amount per share, and
  counts toward total gain. Payments that round to less than a cent are skipped.
- **Mistakes** are fixed with **Transfers → Correction** (parents only), never
  by editing history, so the history always explains the balances. The Setup
  page's **Account check** replays every account's history and confirms it
  matches the balances.

In Firestore: `users/{email}`, `accounts/{name}` (with a `snapshot` of current
balances) and `accounts/{name}/transactions/{000001…}`.

---

## Try it on your computer first (optional, about 2 minutes)

You need [Node.js 22 or newer](https://nodejs.org/).

```powershell
cd C:\Users\brian\capbrokerage
npm install
npm run dev
```

Open http://localhost:8080. This uses **made-up sample data and made-up
prices** (all in memory, so nothing is saved). There's no Google sign-in:
you pick a user from a list, so you can see both the parent view and a kid's
view. To use real prices with the sample data, run
`$env:QUOTES="yahoo"; npm run dev` (PowerShell).

Emails aren't sent in this mode. Sign in as a kid, make a trade, then open
http://localhost:8080/dev/email to see the confirmation email it would have
sent.

Run the tests with `npm test`.

---

## Deploy to Google Cloud

Do this once. Most steps are clicks in the Google Cloud console.

### 1. Create a Google Cloud project

1. Go to https://console.cloud.google.com and create a project (e.g. `cap-brokerage`).
   Note its **Project ID**.
2. Attach a billing account. Cloud Run requires one; this app should cost
   $0/month within the free tiers.
3. Install the [gcloud CLI](https://cloud.google.com/sdk/docs/install), then run:
   ```powershell
   gcloud auth login
   ```

### 2. Fill in `deploy.env`

```powershell
copy deploy.env.example deploy.env
notepad deploy.env
```

Set `PROJECT_ID` and `ADMIN_EMAILS` (your email; separate several with commas).
Leave `GOOGLE_CLIENT_ID` blank for now. `deploy.env` holds a secret and is in
`.gitignore`, so don't commit it.

### 3. First deploy

```powershell
.\deploy.ps1
```

(On a Mac, on Linux or in Cloud Shell, run `./deploy.sh`.) This:

- turns on the needed Google APIs
- creates the Firestore database (in the same region as the app)
- creates a service account named `cap-brokerage` and gives it access to Firestore
- builds and deploys the app

The first run takes a few minutes. It prints the site's URL (like
`https://cap-brokerage-123456789.us-west1.run.app`) and the service account
email (`cap-brokerage@PROJECT_ID.iam.gserviceaccount.com`).

The app has no key file or password: Cloud Run runs it *as* that service
account, which can use this project's Firestore and only the files you share
with it.

### 4. Share the spreadsheet with the service account

Open the CAP Brokerage sheet → **Share** → paste the service account email →
**Editor** → uncheck "Notify people" → Share. The app needs this to import the
old tabs and to keep the read-only copy up to date.

### 5. Set up "Sign in with Google"

In the Cloud console, open **Google Auth Platform**
(https://console.cloud.google.com/auth/overview) for the same project:

1. **Get started**: app name `CAP Brokerage`, your email as support email,
   audience **External**, your email as contact, then Create.
2. **Audience → Test users**: add your email and each kid's Google email.
   While the app is in "Testing" mode, *only these accounts can even reach the
   sign-in step*, which is a second lock on top of the app's own list. You can
   leave it in Testing.
3. **Clients → Create client**: type **Web application**. Under **Authorized
   JavaScript origins**, add the site URL from step 3 (and
   `http://localhost:8080` if you want to test locally). No redirect URIs are
   needed. Then Create.
4. Copy the **Client ID** (ends in `.apps.googleusercontent.com`) into
   `deploy.env` as `GOOGLE_CLIENT_ID`, and deploy again:
   ```powershell
   .\deploy.ps1
   ```

> If a child's Google account is supervised with Family Link, you may need to
> allow it to sign in to third-party apps in Family Link before "Sign in with
> Google" works for them.

### 6. Set things up inside the app

1. Open the site URL and sign in with your (admin) email.
2. **Setup → People**: add each kid's Google email, name, and account name
   (`Connor`, `Alex`, `Pavel`). Add any other parent as a Parent.
3. **Setup → Import from your old spreadsheet tabs**: check the numbers, then
   click **Import selected**.
   - Each kid's current holdings become *starting shares*.
   - **Cost** is estimated from the dollar amounts in each tab's Transaction
     History column, so their existing gains carry over. Adjust anything that
     looks wrong first.
   - `INX` is mapped to `^GSPC` (Yahoo's symbol for the S&P 500 index) and
     `Gold` to `GLD`.
   - **Alex's VGT:** VGT split 8-for-1 on April 21, 2026, and the share count
     in his tab is from before that. The import page flags it and has a
     one-click "multiply by 8" button.
4. **Transfers**: add cash for each kid.

Done. Send the kids the URL. On a phone it also works well saved to the home
screen. The spreadsheet's People, Transactions and Holdings tabs fill in
automatically.

### 7. Trade confirmation emails (optional)

When a kid buys or sells, the app can email them a trade confirmation laid out
like a real brokerage's (order number, quantity, price, commission, settlement
date, cash afterwards) but plainly from CAP Brokerage, with a blind copy to
you. Trades a parent makes don't send one.

It sends through any SMTP server. With Gmail:

1. Turn on 2-Step Verification for the Google account that will send the
   emails, then create an app password at
   https://myaccount.google.com/apppasswords.
2. Add the settings to the Cloud Run service, typing the app password without
   its spaces (use your own region and service name if you changed them):
   ```powershell
   gcloud run services update cap-brokerage --region us-west1 --update-env-vars "SMTP_HOST=smtp.gmail.com,SMTP_PORT=465,SMTP_USER=you@gmail.com,SMTP_PASS=abcdefghijklmnop"
   ```
   This adds these settings and keeps the service's other ones. Deploys from
   `cloudbuild.yaml` only change the code, so they keep them too.

The emails come from "CAP Brokerage" at `SMTP_USER`. The blind copy goes to
`ADMIN_EMAILS`. To send it somewhere else, add `MAIL_BCC` the same way. For
several addresses, start the value with `^;^` so gcloud doesn't split it at
the commas: `--update-env-vars "^;^MAIL_BCC=a@example.com,b@example.com"`.

If you deploy with `.\deploy.ps1`, put the same settings in `deploy.env`
instead (the block is in `deploy.env.example`). That script replaces all of
the service's settings each time it runs, so anything missing from
`deploy.env` is removed.

If an email can't be sent, the trade still goes through and the error is in
the Cloud Run logs. Like `SESSION_SECRET`, the password is stored as an
environment variable on the Cloud Run service.

---

## Day to day

- **Kids** see only their own account: portfolio value and chart, gains,
  holdings, a page for each stock or fund with a Buy/Sell panel, and their
  activity.
- **Buying and selling** is in dollars. Type an amount (or tap $5 / $10 / 25% /
  Sell all), review, confirm. Orders fill immediately at the current price;
  when the market is closed they use the last price. Fractional shares are fine.
  If emails are set up (step 7), the kid gets a trade confirmation and you get
  a blind copy.
- **Parents** also get an account switcher, **Family** (all accounts at a
  glance), **Transfers** (add money / withdraw / correction) and **Setup**
  (people, import, spreadsheet copy, account check).
- **Adding or removing a person**: Setup → People. Removing someone signs them
  out within about 30 seconds; their account and history are kept.

## Updating the app

Change the code, then run `.\deploy.ps1` again. Sign-ins and data are not
affected.

## Backups

The spreadsheet copy is a readable backup of every transaction. For Firestore
itself you can turn on scheduled backups in the console (Firestore → Disaster
recovery). Backup storage is billed separately from the free tier, but at this
size it's pennies.

## Local development against Firestore (optional)

- **Emulator** (no cloud needed): install it with
  `gcloud components install cloud-firestore-emulator`. Start it with
  `gcloud emulators firestore start --host-port=localhost:8085`. Then, in
  another terminal, set `FIRESTORE_EMULATOR_HOST=localhost:8085`,
  `GOOGLE_CLOUD_PROJECT=demo-cap`, `STORE=firestore`, `DEV_LOGIN=1` and
  `ADMIN_EMAILS=you@gmail.com`, and run `npm start`. With
  `FIRESTORE_EMULATOR_HOST` set, `npm test` also runs the API tests against
  the emulator.
- **The real database**: run
  `gcloud auth application-default login`, copy `.env.example` to `.env`, fill
  it in, and run `npm run local`. This acts as *your* Google account, and
  trades you make are real.

---

## Notes and limits

- **Prices**: Yahoo Finance doesn't publish an official API. This app uses the
  widely used `yahoo-finance2` library. If Yahoo blocks or changes something,
  trading pauses with a "can't get prices" message rather than using a wrong
  price. All market data goes through `src/quotes.js`, so switching providers
  means changing that one file.
- **What can be bought**: US-dollar stocks, ETFs, mutual funds and indexes
  (`ALLOWED_TYPES`). Add `CRYPTOCURRENCY` to allow crypto. Individual bonds
  aren't quoted by Yahoo; bond funds/ETFs (BND, AGG, VBTLX, ...) work.
- **Dividends** aren't recorded automatically.
- **Security**: sign-in tokens are verified with Google on the server, every
  request re-checks the allowlist, kids can only open their own account, and
  only parents can move cash, make corrections or manage people. The login
  cookie is HttpOnly, Secure and SameSite.

## Project layout

```
src/server.js     web server and API routes
src/store.js      Firestore (source of truth) and an in-memory version for dev/tests
src/portfolio.js  turns transactions into cash, positions, gains and the value chart
src/trading.js    buy/sell, transfers, corrections, automatic stock splits
src/sheets.js     the read-only spreadsheet copy and reading the old tabs
src/setup.js      Setup page: people, import, spreadsheet copy, account check
src/mail.js       trade confirmation emails (SMTP), BCC to parents
src/confirmation.js  what the trade confirmation email looks like
src/assets/       the logo used in emails
src/quotes.js     market data (Yahoo Finance) with caching
src/auth.js       Google sign-in, allowlist, login cookie
src/dev.js        `npm run dev` (demo data)
public/           the website (plain HTML/CSS/JS, no build step)
test/             npm test
```
