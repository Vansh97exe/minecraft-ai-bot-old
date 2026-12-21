# Minecraft AI Companion

Private-dashboard-controlled Mineflayer bot.

## Current stage
- Password-protected web dashboard.
- Connect/disconnect controls and status display.
- Basic automatic reconnect handling.
- Optional AuthMeReloaded `/register` and `/login` prompt handling.
- AI task execution and owner-only in-game command handling are not implemented yet.

## Environment variables
Set these in your hosting provider's secret/environment-variable settings. Never commit real credentials.

Required: `MC_HOST`, `BOT_USERNAME`, `AUTHME_PASSWORD`, `DASHBOARD_PASSWORD`, and `SESSION_SECRET`.

Optional: `MC_PORT` (25565), `MC_VERSION` (1.21.4), `PORT` (host-provided), and `AUTO_CONNECT` (false by default).

The bot uses offline mode only for servers that explicitly allow offline/cracked clients. AuthMe remains the server's authentication layer; this project does not bypass it.

## Run
1. Copy `.env.example` to a local `.env` file.
2. Fill in the values locally; do not upload `.env`.
3. Run `npm install`, then `npm start`.
4. Open `http://localhost:3000` or the public URL supplied by your host.

AuthMe prompt wording varies by server. If automatic detection does not match, configure `AUTHME_REGISTER_REGEX` and `AUTHME_LOGIN_REGEX` using the exact prompt wording (without sharing the password).

## Security
Use a unique dashboard password and long session secret. On offline-mode servers, a Minecraft username alone does not prove identity, so dashboard actions are separately password-protected. The current dashboard is an initial control panel, not the finished AI companion.
