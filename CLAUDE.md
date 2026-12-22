# Sahla — food delivery app (working name)

Uber Eats-style food delivery app for Algeria. Owner: Akram, who builds it himself with Claude's help.

## Core rule
The courier never pays for an order out of his own pocket. Payment comes before cooking:
- Card (CIB / Edahabia) through Chargily Pay V2 — default, cheaper delivery fee.
- Transfer (BaridiMob or bank app) with a reference code — prepaid, matched before the restaurant starts.
- Cash on delivery — only for trusted customers (after a first prepaid order), with a basket limit (3,000 DA in the prototype). A no-show blocks cash for that phone number.
- The platform pays restaurants (weekly), never the courier.

## Plan
- Business plan & MVP spec (Claude Doc): https://claude.ai/artifact/4CqTjA4iniKo6BUGpXwebG
- Phase 0 (now): 4-week test with 15 restaurants in Akram's hometown, where he knows couriers and restaurant owners, using a Telegram Mini App.
- Phase 1: full MVP (customer app, courier app, restaurant dashboard, admin). Planned stack: Flutter, Supabase, Chargily Pay, Firebase Cloud Messaging.
- Phase 2: pilot in one zone of Algiers. Phase 3: expand.

## This repo
- `index.html` — interactive Telegram Mini App prototype (French UI, sample data, no real payments). Three views: Client, Restaurant, Livreur. State lives in localStorage on one device only.
- Hosted on GitHub Pages: https://akrambensmaine05.github.io/sahla/ — set as the bot's menu button URL in @BotFather.
- Loads https://telegram.org/js/telegram-web-app.js; works in a normal browser without it.

## Next step
Build a small Telegram bot that receives orders from the Mini App and posts each one to a Telegram group with Akram, the restaurant and the courier, so orders travel between phones during the test. Orders are confirmed by hand at first.

## Open questions
- Does DZ Mob Pay / SATIM / BNA (Wimpay) offer a request-to-pay or QR API for businesses?
- Chargily plan fees and the 48-hour hold on payouts.
- Can customer data be hosted outside Algeria (Law 18-07)?
- Commission, delivery fee and courier pay are assumptions (15%, 150/250 DA, 250 DA) to check in the test.
