# Shop API

## Run it
1. `npm install`
2. Copy `.env.example` to `.env` and fill it in
3. `npx prisma db push` (creates or updates the database tables)
4. `npm run dev`

## Run the automated tests
```
npm test
```
No database, internet connection or accounts are needed. The tests start the real app against a
pretend database, and pretend to be Paystack, Cloudinary and your email provider.
Run them after every change. They check the things that must never break: who can see and change
what, how prices and stock are handled, payment confirmation, refunds, and the audit log.

The tests check your own rules. They do not test the real database, Paystack or Brevo, so a
real test payment is still worth doing before you launch.

## Password recovery
The API provides `POST /auth/forgot-password` with `{ "email": "customer@example.com" }` and
emails a one-hour reset link without revealing whether that address has an account.
The storefront should provide a `/reset-password` page to collect the token from the link and a
new password, then submit `{ "token": "...", "password": "..." }` to `POST /auth/reset-password`.
The new password must be 8–100 characters. Apply the updated Prisma schema with `npx prisma db push`.

## Audit log
Refunds, order status changes, bans, role changes, product and category edits and photo uploads
are saved in the `AuditLog` table, and the super admin can read them in the dashboard (Activity tab)
or at `GET /admin/audit`. There is deliberately no way to edit or delete entries.
