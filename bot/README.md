# Sahla bot

Receives orders from the Mini App, posts each one to the Telegram group, and DMs the customer at each step. Node 20+, no dependencies.

## Set up
1. @BotFather: `/newbot` (or use your existing bot) and copy the token.
2. Create a group with you, the restaurant and the courier. Add the bot to it.
3. Send `/id` in the group (bot replies with `chat_id`) and `/id` to the bot in private (your `user_id`). The restaurant and courier do the same.
4. `cp .env.example .env` and fill in `BOT_TOKEN`, `GROUP_CHAT_ID`, `STAFF_IDS` (user ids allowed to press buttons).
5. `node --env-file=.env server.js`

## Make it reachable from the Mini App
The Mini App calls the bot over HTTPS, so the bot needs a public URL.
- Quick test from your PC: `cloudflared tunnel --url http://localhost:3000` gives a temporary `https://….trycloudflare.com`.
- For the 4-week test: any small always-on host (VPS, Render, Fly.io). Keep `data.json` on a persistent disk.

Put that URL in `const API=''` at the top of the script in `../index.html`, commit and push (GitHub Pages redeploys).

## Flow
Order arrives in the group with buttons:
`Paiement reçu` → `Accepté` → `Prête` → `Récupérée` → `Livrée` / `Client absent`.
Cash orders skip the payment step. Cash is refused server-side unless the customer has a delivered prepaid order, is not blocked, and the basket is ≤ 3,000 DA. A no-show blocks the account and the phone number.

## Test
`node test.mjs` (fake Telegram API, no token needed).

## Known limits (test phase)
- Prices come from the Mini App, so the server trusts them. Fine while every order is confirmed by hand; move the menu server-side before real payments.
- Data is one JSON file. Move to Supabase in Phase 1.
