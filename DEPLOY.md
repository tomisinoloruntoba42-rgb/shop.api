# Putting the store online (free)

The plan, all on free plans with free web addresses:

| Part | Where | Address you get |
| --- | --- | --- |
| Database | Neon (a second, separate database for the live store) | none, only used by the API |
| API | Render | `https://your-api-name.onrender.com` |
| Storefront | Netlify | `https://your-store-name.netlify.app` |

Why not Vercel: its free plan is only for non-commercial projects, and a store is commercial.

## Free plan limits to know about
- **Render's free API goes to sleep after 15 minutes without visitors.** The next visitor waits about a minute while it wakes up.
  Render says free services are not meant for production. When real customers start arriving, upgrade the API to Render's
  cheapest paid plan (about $7 a month), which never sleeps.
- Paystack retries webhooks that arrive while the API sleeps, and the order page also checks the payment itself, so a payment is not lost.
- Neon's free database also sleeps when idle and wakes in a few seconds.
- Free web addresses end in `.onrender.com` and `.netlify.app`. A domain of your own (around $10 a year) can be added later.

## Order of work
1. Put both projects on GitHub (private repositories). Never upload `.env` files. The `.gitignore` files already exclude them.
2. Create the live database on Neon, create its tables, and create your admin account.
3. Create the API on Render and fill in its settings.
4. Build the storefront with the API address and upload it to Netlify.
5. Tell the API where the storefront lives, and tell Paystack where to send payment confirmations.
6. Test a full order using Paystack test keys.
7. Switch to live keys when Paystack has approved your account.

## Render settings for the API
- Language/runtime: Node
- Region: Frankfurt
- Branch: main
- Build command: `npm install && npx prisma generate`
- Start command: `npm start`
- Instance type: Free
- Health check path: `/health`
- Environment variables (copy the names exactly):

| Name | Value |
| --- | --- |
| NODE_VERSION | 22 |
| TRUST_PROXY | 1 |
| DATABASE_URL | the connection string of your live Neon database |
| JWT_SECRET | a new long random value (not the one from your computer) |
| PAYSTACK_SECRET_KEY | your Paystack secret key (test key first, live key later) |
| FRONTEND_URL | your Netlify address, like `https://your-store.netlify.app` (no slash at the end) |
| STORE_NAME | your store's name |
| EMAIL_PROVIDER | brevo |
| EMAIL_API_KEY | your Brevo key |
| EMAIL_FROM | your verified sender address |
| OWNER_EMAIL | your email (optional) |
| CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET | from Cloudinary |

Make a new random JWT_SECRET with:
`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

## Live database
On your computer, with the API folder open, temporarily point at the live database and run:
```
npx prisma db push
npm run db:seed
```
For the seed, the live values must be in your `.env` first: `DATABASE_URL`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`
and `SEED_SAMPLE_DATA=false` (so no sample products are added). Afterwards put your test database address back.

## Paystack
Settings, then API Keys & Webhooks. Put this in the **Test Webhook URL** box (and the **Live Webhook URL** box once you go live):
`https://your-api-name.onrender.com/webhooks/paystack`

## Going live
To receive real money, Paystack needs your account activated (identity and bank details, and business documents if registered).
Then replace `PAYSTACK_SECRET_KEY` on Render with your `sk_live_` key, and make sure the Live Webhook URL is set.
Keep the test keys on your computer only.
