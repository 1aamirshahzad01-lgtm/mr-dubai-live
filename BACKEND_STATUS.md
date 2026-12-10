# MR DUBAI LIVE — backend status

This branch adds a secure Firebase foundation; it does not claim that every feature is production-live.

## Implemented in this branch
- Firestore rules deny direct client writes to wallets, rooms, messages, gifts and withdrawals.
- Callable Cloud Functions bootstrap and update member profiles, create rooms, and process gift sends with a Firestore transaction.
- The web app now calls the server for profile bootstrap and profile updates; it no longer attempts direct client-side profile writes.
- Gift prices are server-controlled; the browser cannot choose its own price.
- A wallet ledger records coin spending.
- Functions deploy in the Singapore region (`asia-southeast1`).

## Still required before a real public launch
1. Create/confirm the Firebase Firestore database and deploy these rules/functions.
2. Deploy the updated callable functions and Firestore rules to Firebase; then verify sign-in/profile flows against the live project.
3. Connect the remaining room and chat UI to callable functions and Firestore realtime listeners.
4. Configure a real-time audio/video provider (for example, Agora or LiveKit), its server-issued short-lived tokens, and moderation controls. Firebase alone does not carry live audio.
5. Add trusted payment-provider webhooks before selling coins. Never credit purchased coins from browser code.
6. Design withdrawals only after legal, age, identity, fraud, tax and payment-provider requirements have been reviewed. No real-money withdrawal is implemented here.
7. Add admin custom claims through a trusted server process; never let users assign themselves admin, host, agency or VIP roles.
8. Add reporting, blocking, rate limits, audit logs, privacy policy, terms, data deletion and abuse-response workflows.
9. Add automated tests and test the full sign-up, room, gift and moderation flows.

## Important
The current HTML app still contains preview/demo interactions and localStorage-based sample balances. Do not treat those balances, VIP returns, gifts, store selections or withdrawal previews as real money or production entitlements. The production backend must replace those client-side demo paths before launch.
