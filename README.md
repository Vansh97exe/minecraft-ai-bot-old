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
| `MC_HOST` | `mystromc.fun` |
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

## Survival and schematic builder additions

### Owner-only player interaction

- Public chat and private messages from anyone except `OWNER_USERNAME` are ignored.
- The bot does not relay player messages and does not log chat contents.
- Dashboard server commands that send player messages (`msg`, `tell`, `w`, `say`, etc.) or teleport requests (`tpa`, `tpahere`, `tpaccept`, etc.) are blocked.
- The bot can send `/tpa Vanshisdeadly` or `/tpahere Vanshisdeadly` only. It auto-accepts a request only when the server announcement identifies `Vanshisdeadly`; other requesters are ignored. The generic dashboard command endpoint blocks TPA aliases and player-message commands. Server-wide permissions are still required to stop other players from sending/accepting requests themselves.

### Automatic survival

`AUTO_EAT=true` enables eating safe food when hunger reaches 14 or lower. `AUTO_ARMOR=true` equips better armor from the bot's own inventory. These can be disabled in Render environment variables.

### Owner-only teleport requests

- The generic dashboard Minecraft-command endpoint blocks all known TPA/TPAHERE/TPACCEPT/TPADENY/TPACANCEL and related aliases.
- The dedicated dashboard TPA controls can send only `/tpa Vanshisdeadly`, `/tpahere Vanshisdeadly`, or cancel the bot's outgoing request.
- The authenticated owner can use `!tpa`, `!tpahere`, `!accepttpa`, and `!tpacancel`; no player argument is accepted, so the bot cannot request or accept for another player.
- The bot auto-accepts a recognized incoming request only when a system/server message identifies `Vanshisdeadly`; normal player chat is not used for auto-accept. Requests from other usernames are ignored and never accepted. The parser supports common announcement formats, but a plugin with different wording needs a matching parser pattern. Because offline-mode chat can be spoofed, configure the server plugin permissions too; message text alone is not cryptographic identity proof.

### Schematic construction and farm preparation

1. Connect the bot and upload a Sponge `.schem` or MCEdit `.schematic` from the password-protected dashboard. In-game chat cannot upload or select a schematic.
2. Enter the world anchor X/Y/Z.
3. Enter one or more material chest coordinates, one `x,y,z` per line.
4. Enter one or more tools/armour chest coordinates and one or more temporary-block chest coordinates (one `x,y,z` per line). Select the temporary block item and placement delay.
5. Start the build. The bot checks stock, takes a small pickaxe/tool/armour kit, clears the full schematic bounding box, then builds bottom-up.
6. When a block has no usable adjacent support, it can place a temporary support column (up to 64 blocks down) using the configured temporary-block chests. On a successful build it removes temporary supports that are not needed to hold support-dependent blocks; required supports are retained and reported. If the build is cancelled or fails, inspect remaining temporary supports manually.

The builder checks each placed block's state ID against the schematic. Repeaters and comparators receive a limited attempt to set their delay/mode by interaction. If the server/Mineflayer places a block with the wrong facing, orientation, or state, the build pauses with an explicit mismatch instead of silently accepting it. This is a safety check, not a guarantee that every Minecraft block state can be reconstructed: double-height blocks, containers with contents, signs/text, redstone networks, block entities/NBT, and some plugin-specific blocks may still need manual handling. Schematic state fidelity depends on the server's exact Minecraft version and the schematic format.

The clear-area step is destructive inside the exact schematic bounding box. Do not use it where that volume contains player builds or valuable terrain. The bot stops on protected/unbreakable blocks and on unloaded target chunks. If there is no solid anchor within 64 blocks below a column, it cannot place temporary blocks into open void; place one starter anchor/platform block first. Test first with a small schematic in an empty area. Render deployment and live server behaviour have not been validated in-game.
