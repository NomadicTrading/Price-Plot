# Price-Plot
Product price scatter plot using live eBay listings

## Shared trade messages and notifications

Shared trades (/t/CODE) have a chat between you and the other trader, a Pause option, and your contact info (shown on the trade page and still shown after a link expires).

- **Push notifications** work with no setup. The push keys are made once and kept in the Upstash database. Optional: set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (an `https://` address or `mailto:`) to choose them yourself. On iPhone, notifications only work after the page is added to the Home Screen.
- **Email** (optional) uses Brevo's free plan. Set `BREVO_API_KEY` and `EMAIL_FROM` (a sender address verified in Brevo). Without them, the email option is hidden.

## Shared collections

Share collection (Portfolio tab) makes a link and QR code to a page (/c/CODE) where a customer flips through your cards in a grid, a 4-across grid or a list, searches and filters them, picks the ones they want and sends you a trade or buy request. You choose what's shared (all cards, one portfolio, raw, graded or sealed). The page shows names, conditions, quantities and prices only, never what you paid or your notes, and it updates a few seconds after your portfolio changes. Requests show in the Share collection panel, where Load into trade analyzer puts those cards on your side of a trade, and they use the same push notifications as shared trades. Links last 7, 30 or 90 days; Pause and Stop sharing work like they do for shared trades. Like shared trades, the cards are kept in the Upstash database; without it they're lost when the server restarts.

## Chinese cards

TCGplayer sells no Chinese cards, so the search bar finds them in TCGdex (free, no key needed): type the code and number from the bottom of the card ("CSV2C 050/128", "SV2a 025 chinese"), a Chinese name, or pick Chinese under Refine. A Chinese card's price is estimated from eBay listings (asking prices) when you open it, and you can set your own.

## Alerts

The bell at the top opens Alerts. Tap **Set alert** on a card (TCGplayer tab or a portfolio card) to watch it: price crosses a number, price moves up/down by a %, a new eBay listing under a % of TCGplayer market, a new TCGplayer sale, TCGplayer listings drying up, and PSA 10 vs raw (worth grading). Watching also holds saved eBay searches. Settings has the portfolio value digest (daily or weekly), a reprice reminder, quiet hours and a per-card limit. TCGplayer checks run once an hour for everyone (`ALERTS_EVERY_MINUTES` changes that). Anything that uses an eBay search (underpriced listings, saved searches, PSA 10 prices) runs once a day per card or search, plus once when the alert is saved. Each phone's alerts are kept under a private key (no account), in the Upstash database.

- **Checking with the app closed:** Render's free tier sleeps after 15 minutes without visits, and nothing is checked while it sleeps. Set up a free scheduler (for example cron-job.org) to open `https://price-plot.onrender.com/api/alerts/tick` every 15 minutes. That keeps the server awake and runs the checks.
- **eBay limit:** alerts use at most `ALERTS_EBAY_DAILY` eBay calls a day (default 500), so searches in the app keep the rest of eBay's 5,000.
- Notifications use the same push setup as shared trades, and email (optional) uses the same Brevo settings.
