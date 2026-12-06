# Price-Plot
Product price scatter plot using live eBay listings

## Shared trade messages and notifications

Shared trades (/t/CODE) have a chat between you and the other trader, a Pause option, and your contact info (shown on the trade page and still shown after a link expires).

- **Push notifications** work with no setup. The push keys are made once and kept in the Upstash database. Optional: set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (an `https://` address or `mailto:`) to choose them yourself. On iPhone, notifications only work after the page is added to the Home Screen.
- **Email** (optional) uses Brevo's free plan. Set `BREVO_API_KEY` and `EMAIL_FROM` (a sender address verified in Brevo). Without them, the email option is hidden.
