# Flutter AI Bot

Telegram bot: idea -> AI writes Flutter code -> GitHub Actions builds APK -> link sent to the user.

1. Create a PUBLIC GitHub repo named `flutter-builds` and upload all files (including `.github/workflows/build-flutter.yml`).
2. Fill the empty values in `src/config/secrets.ts` (or set them as Vercel environment variables): `TELEGRAM_BOT_TOKEN`, `GITHUB_TOKEN`.
3. Import the repo in Vercel and deploy.
4. Open once: `https://<project>.vercel.app/api/webhook?setup=<CRON_SECRET>`
5. Add the bot as admin in the forced-subscription channel.
