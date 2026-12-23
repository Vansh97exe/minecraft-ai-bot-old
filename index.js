
'use strict';

require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const { loadConfig } = require('./src/config');
const { createBot, createLogger } = require('./src/bot');
const { createTaskPlanner } = require('./src/task-planner');
const { isRestrictedPlayerCommand } = require('./src/tpa-policy');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const dashboardPassword = process.env.DASHBOARD_PASSWORD || '';
const sessionSecret = process.env.SESSION_SECRET || '';

if (dashboardPassword.length < 8 || sessionSecret.length < 32) {
  console.error('Set DASHBOARD_PASSWORD (at least 8 characters) and SESSION_SECRET (at least 32 characters).');
  process.exit(1);
}

app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use(session({
  name: 'mc-companion.sid',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    // Render terminates HTTPS at its proxy; trust proxy is enabled above.
    secure: 'auto',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

let active = null;
let state = 'offline';
let lastError = null;
let reconnectEnabled = false;
let reconnectTimer = null;
let reconnectAttempts = 0;
let stopping = false;
let config = null;
let logger = console;
let lastServerCommandAt = 0;

const activity = [];

function addActivity(message) {
  activity.push({
    at: new Date().toISOString(),
    message: String(message).slice(0, 500)
  });
  if (activity.length > 100) activity.shift();
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function publicStatus() {
  return {
    state,
    username: process.env.BOT_USERNAME || null,
    server: process.env.MC_HOST
      ? `${process.env.MC_HOST}:${process.env.MC_PORT || '25565'}`
      : null,
    lastError,
    health: active?.bot?.health ?? null,
    food: active?.bot?.food ?? null,
    position: active?.bot?.entity
      ? active.bot.entity.position.floored()
      : null,
    build: active?.getRuntime?.()?.builder?.getProgress?.() || null,
    survival: active?.getRuntime?.()?.survival?.getStatus?.() || null
  };
}

function scheduleReconnect() {
  if (!reconnectEnabled || reconnectTimer || stopping) return;

  const delay = Math.min(60000, 5000 * (2 ** Math.min(reconnectAttempts, 4)));
  reconnectAttempts++;
  state = 'reconnecting';

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startBot();
  }, delay);

  if (reconnectTimer.unref) reconnectTimer.unref();
}

function startBot() {
  if (active || ['connecting', 'logging-in', 'online'].includes(state)) return;

  try {
    config = loadConfig();
    logger = createLogger(config.logLevel);
    lastError = null;
    state = 'connecting';

    const created = createBot(config, { logger });
    active = created;

    addActivity(`Connecting to ${config.host}:${config.port} as ${config.username}.`);

    const instance = created.bot;

    instance.on('login', () => {
      if (active === created) state = 'logging-in';
    });

    instance.on('spawn', () => {
      if (active !== created) return;
      state = 'online';
      addActivity('Bot spawned and is online.');
      reconnectAttempts = 0;
      lastError = null;
    });

    instance.on('end', (reason) => {
      if (active !== created) return;

      active = null;
      state = 'offline';
      addActivity(`Connection closed: ${String(reason || 'unknown')}`);

      if (!stopping && reason) {
        lastError = `Disconnected: ${String(reason).slice(0, 180)}`;
      }

      scheduleReconnect();
    });

    instance.on('kicked', (reason) => {
      if (active !== created) return;
      lastError = `Kicked: ${String(reason).slice(0, 180)}`;
    });

    instance.on('error', (err) => {
      if (active !== created) return;
      lastError = err?.message || 'Minecraft connection error';
      addActivity(`Error: ${lastError}`);
    });

  } catch (err) {
    active = null;
    state = 'offline';
    lastError = err.message || 'Could not start bot';
    addActivity(`Start failed: ${lastError}`);
    console.error('Bot start failed:', lastError);
    scheduleReconnect();
  }
}

function stopBot() {
  reconnectEnabled = false;
  stopping = true;

  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const old = active;
  active = null;
  state = 'offline';

  addActivity('Bot disconnected from dashboard.');

  if (old) {
    try {
      old.shutdown('dashboard disconnect');
    } catch (err) {
      console.error('Shutdown failed:', err.message);
    }
  }

  stopping = false;
}

function requireDashboard(req, res, next) {
  if (req.session?.authenticated === true) return next();
  return res.status(401).json({ error: 'Please sign in to the dashboard.' });
}

const loginAttempts = new Map();

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

app.get('/', (_req, res) => res.type('html').send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Minecraft AI Companion</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(ellipse at 15% 0%,#1b3650 0%,#0b1220 45%,#080d16 100%);color:#edf2f7;font:15px system-ui;min-height:100vh;padding:28px}
main{width:min(1120px,100%);margin:0 auto;background:#111c2b;border:1px solid #293b51;border-radius:22px;padding:28px;box-shadow:0 24px 80px #0008}
section{margin-top:22px;padding:18px;background:#0d1725;border:1px solid #26384d;border-radius:16px}
h1{font-size:28px;letter-spacing:-.5px;margin:0}h3{margin:4px 0 12px} .muted{color:#91a6bd} .status{border:1px solid #2c4058;color:#cde7f8}
h1{font-size:25px}
p{color:#aebbd0}
.muted{font-size:13px}
.status{white-space:pre-line;padding:14px;background:#111b28;border-radius:12px;margin:18px 0}
input,button{width:100%;padding:13px;border-radius:10px;font:inherit;margin-top:10px}
input{background:#101824;border:1px solid #40516a;color:white}
button{border:0;background:#7dd3fc;color:#10202b;font-weight:700;cursor:pointer}
.secondary{background:#34445a;color:#edf2f7}
.hidden{display:none}
.error{color:#fca5a5;min-height:22px}
.taskrow{display:flex;gap:8px;flex-wrap:wrap}
.taskrow input{flex:1;min-width:180px}
.taskrow button{width:auto;min-width:110px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
.grid input{margin-top:5px}
button:hover{filter:brightness(1.1)}button:disabled{opacity:.45;cursor:not-allowed}
.pill{display:inline-block;padding:5px 10px;border:1px solid #36516a;border-radius:99px;color:#9bd8f5;font-size:12px}
.log{height:170px;overflow:auto;white-space:pre-wrap;background:#0c121c;border:1px solid #344154;border-radius:10px;padding:12px;font:12px ui-monospace,monospace;color:#b8c6d9}
.hint{font-size:12px;color:#9aabc1}
</style>
</head>
<body>
<main>
<h1>⛏ Minecraft AI Companion</h1>
<p class="muted">Private owner control panel</p>

<section id="login">
<p>Sign in with your dashboard password.</p>
<form id="loginForm" autocomplete="on">
<input id="password" name="password" type="password" autocomplete="current-password" placeholder="Dashboard password" required>
<button id="loginBtn" type="submit">Sign in</button>
</form>
<p id="loginError" class="error" role="status" aria-live="polite"></p>
</section>

<section id="panel" class="hidden">
<div class="status" id="status">Loading…</div>

<button id="connectBtn">Connect bot</button>
<button id="disconnectBtn" class="secondary">Disconnect bot</button>

<section>
<h3>Survival automation</h3>
<div class="taskrow">
<label><input id="autoEatToggle" type="checkbox" checked style="width:auto"> Auto-eat at low hunger</label>
<label><input id="autoArmorToggle" type="checkbox" checked style="width:auto"> Auto-equip better armor</label>
<button id="saveSurvivalBtn">Save survival settings</button>
</div>
<p id="survivalSettingsStatus" class="hint">Automation runs while the bot is online.</p>
</section>

<h3>Task command</h3>
<div class="taskrow">
<input id="taskInput" maxlength="240" placeholder="e.g. follow me / mine 8 oak log">
<button id="taskBtn">Run task</button>
</div>
<p class="hint">
Supported: follow me, come here, stop, inventory, status,
go to x y z, mine N block, mine area block radius N,
craft N item, eat, equip item.
</p>

<section>
<h3>Blueprint / farm builder <span class="pill">dashboard upload only</span></h3>
<p class="hint">Upload .schem/.schematic here. Coordinates use one x,y,z line per chest. The bot checks materials, prepares its tools, clears the exact schematic footprint, then builds bottom-up.</p>
<input id="schematicFile" type="file" accept=".schem,.schematic">
<div class="grid">
<label>Build anchor X<input id="buildX" type="number" placeholder="X"></label>
<label>Build anchor Y<input id="buildY" type="number" placeholder="Y"></label>
<label>Build anchor Z<input id="buildZ" type="number" placeholder="Z"></label>
<label>Material chests (one x,y,z per line)<textarea id="materialChests" rows="3" placeholder="100,64,100&#10;101,64,100"></textarea></label>
<label>Tools / armour chests (one x,y,z per line)<textarea id="toolsChests" rows="3" placeholder="110,64,100&#10;111,64,100"></textarea></label>
<label>Temporary-block chests (one x,y,z per line)<textarea id="tempChests" rows="3" placeholder="120,64,100&#10;121,64,100"></textarea></label>
<label>Temporary block item<input id="temporaryBlock" value="cobblestone"></label>
<label>Placement delay (ms, 100–2000)<input id="placementDelay" type="number" min="100" max="2000" value="180"></label>
</div>
<div class="taskrow"><button id="uploadSchematicBtn">Upload schematic</button><button id="startBuildBtn">Clear area + build</button><button id="stopBuildBtn" class="secondary">Stop build</button></div>
<p id="buildStatus" class="hint">No schematic uploaded.</p>
</section>

<section>
<h3>Owner-only teleport requests</h3>
<p class="hint">Bot requests can target only Vanshisdeadly. Incoming requests are accepted only when the server identifies Vanshisdeadly as the requester.</p>
<div class="taskrow"><button id="tpaOwnerBtn">Bot → TPA Vanshisdeadly</button><button id="tpahereOwnerBtn">Bot → TPahere Vanshisdeadly</button><button id="tpaCancelBtn" class="secondary">Cancel bot request</button></div>
<p id="tpaStatus" class="hint"></p>
</section>

<h3>Minecraft server command</h3>
<div class="taskrow">
<input id="serverCommand" maxlength="100"
placeholder="e.g. sellgui, sellall">
<button id="serverCommandBtn">Send</button>
</div>

<p class="hint">
Sends a server command as the bot. Teleport-request commands (tpa, tpahere, tpaccept) are blocked. The bot ignores other players.
</p>

<p id="actionError" class="error"></p>

<h3>Activity</h3>
<div class="log" id="activity">Waiting for activity…</div>

<button id="logoutBtn" class="secondary">Sign out</button>
</section>
</main>

<script>
const login = document.getElementById('login');
const panel = document.getElementById('panel');

async function api(path, options = {}) {
  const r = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  const d = await r.json().catch(() => ({}));

  if (!r.ok) {
    if (r.status === 401 && path !== '/api/login') showLogin();
    throw new Error(d.error || "Request failed (" + r.status + ")");
  }
  return d;
}

function showPanel() {
  login.classList.add('hidden');
  panel.classList.remove('hidden');
  refresh();
}

function showLogin() {
  panel.classList.add('hidden');
  login.classList.remove('hidden');
}

async function refresh() {
  try {
    const s = await api('/api/status');

    document.getElementById('status').textContent =
      'Status: ' + s.state +
      '\\nBot: ' + (s.username || 'not configured') +
      '\\nServer: ' + (s.server || 'not configured') +
      (s.lastError ? '\\nNote: ' + s.lastError : '') +
      (s.survival ? '\\nHealth: ' + s.survival.health + '/20 | Food: ' + s.survival.food + '/20 | Auto-eat: ' + (s.survival.autoEat ? 'ON' : 'OFF') + ' | Auto-armor: ' + (s.survival.autoArmor ? 'ON' : 'OFF') : '');

    if (s.survival) { document.getElementById('autoEatToggle').checked = !!s.survival.autoEat; document.getElementById('autoArmorToggle').checked = !!s.survival.autoArmor; }
    const build = await api('/api/schematic/status');
    if (build.progress) document.getElementById('buildStatus').textContent = (build.progress.phase + ': ' + build.progress.completed + '/' + build.progress.total + ' blocks; cleared ' + (build.progress.cleared || 0) + '.');
    const a = await api('/api/activity');
    document.getElementById('activity').textContent =
      a.items.map(x => '[' + x.at + '] ' + x.message).join('\\n') ||
      'Waiting for activity…';

  } catch (e) {
    showLogin();
  }
}

document.getElementById('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();

  const button = document.getElementById('loginBtn');
  const error = document.getElementById('loginError');
  const password = document.getElementById('password').value;

  error.textContent = 'Signing in…';
  button.disabled = true;
  button.textContent = 'Signing in…';

  try {
    await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password })
    });

    document.getElementById('password').value = '';
    error.textContent = '';
    showPanel();
  } catch (e) {
    error.textContent = e.message || 'Sign in failed. Check the Render logs.';
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in';
  }
});

document.getElementById('connectBtn').onclick = async () => {
  try {
    await api('/api/connect', { method: 'POST' });
    refresh();
  } catch (e) {
    document.getElementById('actionError').textContent = e.message;
  }
};

document.getElementById('disconnectBtn').onclick = async () => {
  try {
    await api('/api/disconnect', { method: 'POST' });
    refresh();
  } catch (e) {
    document.getElementById('actionError').textContent = e.message;
  }
};

document.getElementById('taskBtn').onclick = async () => {
  const el = document.getElementById('actionError');
  el.textContent = 'Running…';

  try {
    const d = await api('/api/task', {
      method: 'POST',
      body: JSON.stringify({
        task: document.getElementById('taskInput').value
      })
    });

    el.textContent = d.result;
    document.getElementById('taskInput').value = '';
    refresh();

  } catch (e) {
    el.textContent = e.message;
  }
};

document.getElementById('taskInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('taskBtn').click();
});

async function sendServerCommand() {
  const el = document.getElementById('actionError');
  const input = document.getElementById('serverCommand');

  el.textContent = 'Sending…';

  try {
    const d = await api('/api/minecraft-command', {
      method: 'POST',
      body: JSON.stringify({ command: input.value })
    });

    el.textContent = d.result;
    input.value = '';
    refresh();

  } catch (e) {
    el.textContent = e.message;
  }
}

document.getElementById('serverCommandBtn').onclick = sendServerCommand;

document.getElementById('serverCommand').addEventListener('keydown', e => {
  if (e.key === 'Enter') sendServerCommand();
});

document.getElementById('saveSurvivalBtn').onclick = async () => {
  const status = document.getElementById('survivalSettingsStatus');
  try {
    const d = await api('/api/survival/settings', { method: 'POST', body: JSON.stringify({ autoEat: document.getElementById('autoEatToggle').checked, autoArmor: document.getElementById('autoArmorToggle').checked }) });
    status.textContent = 'Saved. Auto-eat: ' + (d.settings.autoEat ? 'ON' : 'OFF') + ' | Auto-armor: ' + (d.settings.autoArmor ? 'ON' : 'OFF');
  } catch (e) { status.textContent = e.message; }
};

document.getElementById('uploadSchematicBtn').onclick = async () => {
  const file = document.getElementById('schematicFile').files[0];
  const status = document.getElementById('buildStatus');
  if (!file) { status.textContent = 'Choose a .schem or .schematic file first.'; return; }
  status.textContent = 'Uploading and reading schematic…';
  try {
    const r = await fetch('/api/schematic/upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, body: file });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Upload failed');
    status.textContent = d.summary.filename + ': ' + d.summary.total + ' blocks, size ' + d.summary.size.x + '×' + d.summary.size.y + '×' + d.summary.size.z + '. Materials: ' + d.summary.materials.map(m => m.name + ' ×' + m.count).join(', ');
  } catch (e) { status.textContent = e.message; }
};
function parseCoordLine(value, label) {
  const parts = String(value || '').trim().split(',').map(x => Number(x.trim()));
  if (parts.length !== 3 || parts.some(x => !Number.isInteger(x))) throw new Error(label + ' must be x,y,z using whole numbers.');
  return {x:parts[0],y:parts[1],z:parts[2]};
}
function parseCoordLines(value, label) {
  const lines = String(value || '').split(/\\r?\\n/).map(x => x.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Provide at least one ' + label.toLowerCase() + ' coordinate.');
  if (lines.length > 20) throw new Error('Maximum 20 ' + label.toLowerCase() + ' coordinates are allowed.');
  const seen = new Set();
  return lines.map((line, i) => {
    const pos = parseCoordLine(line, label + ' line ' + (i + 1));
    const key = pos.x + ',' + pos.y + ',' + pos.z;
    if (seen.has(key)) throw new Error(label + ' contains duplicate coordinate ' + key + '.');
    seen.add(key);
    return pos;
  });
}
document.getElementById('startBuildBtn').onclick = async () => {
  const read = id => Number(document.getElementById(id).value);
  const status = document.getElementById('buildStatus');
  try {
    const values = ['buildX','buildY','buildZ'];
    if (values.some(id => document.getElementById(id).value.trim() === '')) throw new Error('Fill in the three build anchor coordinates.');
    const materialChests = document.getElementById('materialChests').value.split(/\\r?\\n/).map(x=>x.trim()).filter(Boolean).map((x,i)=>parseCoordLine(x,'Material chest line '+(i+1)));
    const toolsChests = parseCoordLines(document.getElementById('toolsChests').value,'Tools chest');
    const temporaryChests = parseCoordLines(document.getElementById('tempChests').value,'Temporary-block chest');
    status.textContent = 'Preparing tools, checking chests and clearing the footprint…';
    const d = await api('/api/schematic/build', { method:'POST', body:JSON.stringify({
      anchor:{x:read('buildX'),y:read('buildY'),z:read('buildZ')}, materialChests, toolsChests, temporaryChests,
      temporaryBlock:document.getElementById('temporaryBlock').value.trim(), delayMs:read('placementDelay'), clearArea:true
    }) });
    status.textContent = d.result;
  } catch (e) { status.textContent = e.message; }
};
document.getElementById('stopBuildBtn').onclick = async () => {
  const status = document.getElementById('buildStatus');
  try { const d = await api('/api/schematic/stop', { method: 'POST' }); status.textContent = d.result; }
  catch (e) { status.textContent = e.message; }
};

async function sendOwnerTpa(action) {
  const status = document.getElementById('tpaStatus');
  try { const d = await api('/api/tpa', {method:'POST',body:JSON.stringify({action})}); status.textContent = d.result; }
  catch(e) { status.textContent = e.message; }
}
document.getElementById('tpaOwnerBtn').onclick = () => sendOwnerTpa('tpa');
document.getElementById('tpahereOwnerBtn').onclick = () => sendOwnerTpa('tpahere');
document.getElementById('tpaCancelBtn').onclick = () => sendOwnerTpa('cancel');

document.getElementById('logoutBtn').onclick = async () => {
  await api('/api/logout', { method: 'POST' });
  showLogin();
};

api('/api/status').then(showPanel).catch(showLogin);

setInterval(() => {
  if (!panel.classList.contains('hidden')) refresh();
}, 5000);
</script>
</body>
</html>`));

app.post('/api/login', (req, res) => {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const attempts = loginAttempts.get(key) || { count: 0, until: 0 };

  if (attempts.until > now) {
    return res.status(429).json({ error: 'Too many attempts. Wait a few minutes.' });
  }

  if (!safeEqual(req.body?.password || '', dashboardPassword)) {
    attempts.count++;

    if (attempts.count >= 5) {
      attempts.count = 0;
      attempts.until = now + 5 * 60 * 1000;
    }

    loginAttempts.set(key, attempts);
    return res.status(401).json({ error: 'Incorrect password.' });
  }

  loginAttempts.delete(key);

  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Could not create session.' });

    req.session.authenticated = true;
    req.session.save((saveErr) => {
      if (saveErr) return res.status(500).json({ error: 'Could not save dashboard session. Please try again.' });
      res.json({ ok: true });
    });
  });
});

app.post('/api/logout', requireDashboard, (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/status', requireDashboard, (_req, res) => {
  res.json(publicStatus());
});

app.post('/api/connect', requireDashboard, (_req, res) => {
  reconnectEnabled = true;
  stopping = false;
  reconnectAttempts = 0;
  startBot();

  res.json({ ok: true, status: publicStatus() });
});

app.post('/api/disconnect', requireDashboard, (_req, res) => {
  stopBot();
  res.json({ ok: true, status: publicStatus() });
});

app.get('/api/activity', requireDashboard, (_req, res) => {
  res.json({ items: activity.slice(-60) });
});

// Send a server command as the Minecraft bot.
app.post('/api/minecraft-command', requireDashboard, (req, res) => {
  if (!active || state !== 'online' || !active.bot) {
    return res.status(409).json({
      error: 'Connect the bot and wait until it is online.'
    });
  }

  let command = String(req.body?.command || '').trim();

  if (!command || command.length > 100) {
    return res.status(400).json({
      error: 'Enter a Minecraft command up to 100 characters.'
    });
  }

  // Block multiple commands, control characters and command injection.
  if (/[\r\n\u0000-\u001f\u007f]/.test(command) || command.includes(';')) {
    return res.status(400).json({
      error: 'Only one command per send is allowed.'
    });
  }

  // Accept either "sellall" or "/sellall" before checking the command name.
  command = command.replace(/^\/+/, '');

  // Never send player-to-player chat or teleport-request commands.
  if (isRestrictedPlayerCommand(command)) {
    return res.status(403).json({ error: 'Player messaging and teleport-request commands are disabled.' });
  }

  if (!/^[A-Za-z0-9_:-]+(?:\s+[A-Za-z0-9_:.+-]+)*$/.test(command)) {
    return res.status(400).json({
      error: 'Invalid command format. Use command names and arguments only.'
    });
  }

  // Prevent command spam.
  const now = Date.now();

  if (now - lastServerCommandAt < 1000) {
    return res.status(429).json({
      error: 'Please wait a second between server commands.'
    });
  }

  lastServerCommandAt = now;

  try {
    active.bot.chat('/' + command);

    addActivity('Dashboard server command sent: /' + command);

    res.json({
      ok: true,
      result: 'Sent to Minecraft: /' + command
    });

  } catch (err) {
    const message = err?.message || 'Could not send command.';
    addActivity('Server command error: ' + message);

    res.status(500).json({ error: message });
  }
});

app.post('/api/tpa', requireDashboard, (req, res) => {
  if (!active || state !== 'online' || !active.bot) return res.status(409).json({error:'Connect the bot first.'});
  const action = String(req.body?.action || '').toLowerCase();
  const allowed = { tpa:`/tpa ${config.owner}`, tpahere:`/tpahere ${config.owner}`, cancel:'/tpacancel' };
  if (!Object.hasOwn(allowed, action)) return res.status(400).json({error:'Only owner-directed TPA, TPahere and cancel are available.'});
  try { active.bot.chat(allowed[action]); addActivity(`Owner-only teleport action: ${action} (target ${config.owner}).`); res.json({ok:true,result:`Sent ${action} request command${action==='cancel'?'':' to '+config.owner}.`}); }
  catch (err) { res.status(500).json({error:err.message || 'Could not send teleport command.'}); }
});

app.post('/api/survival/settings', requireDashboard, (req, res) => {
  const survival = active?.getRuntime?.()?.survival;
  if (!survival) return res.status(409).json({ error: 'Connect the bot first.' });
  const settings = survival.setOptions({ autoEat: req.body?.autoEat, autoArmor: req.body?.autoArmor });
  addActivity(`Survival settings updated: auto-eat ${settings.autoEat ? 'on' : 'off'}, auto-armor ${settings.autoArmor ? 'on' : 'off'}.`);
  res.json({ ok: true, settings });
});

let uploadedSchematicName = null;
app.post('/api/schematic/upload', requireDashboard, express.raw({ type: 'application/octet-stream', limit: '5mb' }), async (req, res) => {
  if (!active || state !== 'online') return res.status(409).json({ error: 'Connect the bot first.' });
  try {
    const runtime = active.getRuntime();
    if (!runtime?.builder) return res.status(409).json({ error: 'Builder is still loading.' });
    const filename = decodeURIComponent(String(req.get('X-File-Name') || 'build.schem')).replace(/[\\/]/g, '_');
    const summary = await runtime.builder.load(req.body, filename);
    uploadedSchematicName = filename;
    addActivity(`Schematic loaded: ${filename} (${summary.total} blocks).`);
    res.json({ ok: true, summary });
  } catch (err) { res.status(400).json({ error: err.message || 'Could not read schematic.' }); }
});

app.post('/api/schematic/build', requireDashboard, async (req, res) => {
  if (!active || state !== 'online') return res.status(409).json({ error: 'Connect the bot first.' });
  try {
    const builder = active.getRuntime()?.builder;
    if (!builder) return res.status(409).json({ error: 'Builder is still loading.' });
    addActivity(`Build requested${uploadedSchematicName ? `: ${uploadedSchematicName}` : ''}.`);
    builder.start({ anchor: req.body?.anchor, materialChests: req.body?.materialChests, toolsChests: req.body?.toolsChests, temporaryChests: req.body?.temporaryChests, temporaryBlock: req.body?.temporaryBlock, clearArea: req.body?.clearArea !== false, delayMs: req.body?.delayMs })
      .then(result => addActivity(result.message))
      .catch(err => addActivity(`Build error: ${err.message}`));
    res.json({ ok: true, result: 'Build job started. Watch Activity for progress and errors.' });
  } catch (err) { addActivity(`Build error: ${err.message}`); res.status(400).json({ error: err.message || 'Build failed.' }); }
});

app.get('/api/schematic/status', requireDashboard, (_req, res) => {
  const builder = active?.getRuntime?.()?.builder;
  res.json({ summary: builder?.summary?.() || null, progress: builder?.getProgress?.() || null });
});

app.post('/api/schematic/stop', requireDashboard, (_req, res) => {
  const builder = active?.getRuntime?.()?.builder;
  const stopped = builder?.stop?.() || false;
  res.json({ ok: true, result: stopped ? 'Build stop requested.' : 'No build is currently running.' });
});

app.post('/api/task', requireDashboard, async (req, res) => {
  if (!active || state !== 'online') {
    return res.status(409).json({
      error: 'Connect the bot and wait until it is online.'
    });
  }

  const task = String(req.body?.task || '').trim();

  if (!task || task.length > 240) {
    return res.status(400).json({
      error: 'Enter a task up to 240 characters.'
    });
  }

  try {
    const runtime = active.getRuntime();

    if (!runtime || !runtime.navigation || !runtime.mining) {
      return res.status(409).json({
        error: 'Bot is still loading its world. Try again in a moment.'
      });
    }

    const planner = createTaskPlanner({
      bot: active.bot,
      getRuntime: active.getRuntime,
      ownerName: config.owner,
      report: addActivity
    });

    addActivity(`Dashboard task: ${task}`);

    const result = await planner.run(task);

    addActivity(`Task result: ${result}`);

    res.json({ ok: true, result });

  } catch (err) {
    const message = err?.message || 'Task failed.';

    addActivity(`Task error: ${message}`);

    res.status(400).json({ error: message });
  }
});

const server = app.listen(PORT, () => {
  console.log(`Minecraft AI Companion dashboard listening on port ${PORT}`);
});

function shutdown() {
  stopBot();

  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

process.on('unhandledRejection', (err) => {
  console.error(
    'Unhandled promise rejection:',
    err?.message || err
  );
});
