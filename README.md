# Minecraft AI Companion — Final build

A private dashboard-controlled Mineflayer companion for the configured Minecraft server. It includes a deterministic natural-language task router; it does **not** require an external AI API key.

## Features
- Password-protected dashboard with login throttling, connect/disconnect, live status, health/food/position, recent activity and task input.
- Dashboard task phrases: `follow me`, `come here`, `stop`, `inventory`, `status`, `go to 10 64 -20`, `mine 8 oak log`, `mine area stone radius 3`, `craft 4 torch`, `eat`, and `equip iron pickaxe`.
- In-game owner-authenticated command system from Stage 4B. Only `OWNER_USERNAME` can start an HMAC challenge; all other players are ignored. Use `!auth` and generate the response code with `npm run auth -- <challenge>` on a trusted device.
- Safe pathfinding (no digging, no tower/parkour), follow, manual movement, bounded mining, inventory/tool handling and deny-listed protected blocks.
- AuthMeReloaded prompt handling for the bot account (`/register` or `/login`) and reconnect after unexpected disconnects.
- `/healthz` hosting health endpoint.

## Configure Render
Set these environment variables in Render. Do not commit real values:

| Variable | Value |
|---|---|
| `MC_HOST` | `mystormc.fun` |
| `MC_PORT` | `20048` |
| `MC_VERSION` | `1.21.4` |
| `BOT_USERNAME` | A separate bot username (not the owner) |
| `MC_AUTH` | `offline` only if the server accepts offline-mode clients |
| `OWNER_USERNAME` | `Vanshisdeadly` |
| `OWNER_SECRET` | Random secret, at least 32 characters |
| `AUTHME_PASSWORD` | The bot account's own AuthMe password |
| `DASHBOARD_PASSWORD` | Your private dashboard password, at least 8 characters |
| `SESSION_SECRET` | Random secret, at least 32 characters |
| `NODE_ENV` | `production` |
| `AUTO_CONNECT` | `false` (connect from the dashboard) |

Generate a secret locally with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Generate separate values for `OWNER_SECRET` and `SESSION_SECRET`. Never paste secrets into chat or GitHub. If AuthMe's prompt wording differs, set `AUTHME_REGISTER_REGEX` and `AUTHME_LOGIN_REGEX` to match the exact server prompt.

## Local run
1. Copy `.env.example` to `.env` and fill it in privately.
2. Run `npm install` (Node.js 20 or newer).
3. Run `npm test`.
4. Run `npm start` and open `http://localhost:3000`.

## Important limitations
- This project is not a general-purpose reasoning LLM. The task router supports the documented phrases and rejects unknown requests rather than guessing. Crafting depends on available ingredients and a nearby crafting table when required.
- The bot has no autonomous PvP/combat module. It does not intentionally attack players or mobs.
- Offline-mode username identity is not cryptographic. The in-game HMAC challenge and dashboard password reduce impersonation risk, but a server-side premium identity system is stronger.
- Render's free web services can sleep; continuous 24/7 bot uptime is not guaranteed. Reconnect logic only runs while the service process is awake.
- The Minecraft server must be online and reachable for live connection tests. AuthMe prompt matching may need adjustment after seeing the exact prompt text.
