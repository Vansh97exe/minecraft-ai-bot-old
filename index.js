
'use strict';

require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const { loadConfig } = require('./src/config');
const { createBot, createLogger } = require('./src/bot');
const { createTaskPlanner } = require('./src/task-planner');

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
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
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
      : null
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
body{margin:0;background:#10151f;color:#edf2f7;font:16px system-ui;min-height:100vh;display:grid;place-items:center;padding:20px}
main{width:min(540px,100%);background:#1b2432;border:1px solid #344154;border-radius:18px;padding:26px}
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
.taskrow{display:flex;gap:8px}
.taskrow input{flex:1;min-width:0}
.taskrow button{width:auto;min-width:100px}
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
<input id="password" type="password" autocomplete="current-password" placeholder="Dashboard password">
<button id="loginBtn">Sign in</button>
<p id="loginError" class="error"></p>
</section>

<section id="panel" class="hidden">
<div class="status" id="status">Loading…</div>

<button id="connectBtn">Connect bot</button>
<button id="disconnectBtn" class="secondary">Disconnect bot</button>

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

<h3>Minecraft server command</h3>
<div class="taskrow">
<input id="serverCommand" maxlength="100"
placeholder="e.g. sellgui, sellall, tpaccept, tpa PlayerName">
<button id="serverCommandBtn">Send</button>
</div>

<p class="hint">
Sends a command as the bot to the Minecraft server.
Slash is optional. One command at a time.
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
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  const d = await r.json().catch(() => ({}));

  if (!r.ok) throw new Error(d.error || 'Request failed');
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
      (s.lastError ? '\\nNote: ' + s.lastError : '');

    const a = await api('/api/activity');
    document.getElementById('activity').textContent =
      a.items.map(x => '[' + x.at + '] ' + x.message).join('\\n') ||
      'Waiting for activity…';

  } catch (e) {
    showLogin();
  }
}

document.getElementById('loginBtn').onclick = async () => {
  const el = document.getElementById('loginError');
  el.textContent = '';

  try {
    await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        password: document.getElementById('password').value
      })
    });

    showPanel();
  } catch (e) {
    el.textContent = e.message;
  }
};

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
    res.json({ ok: true });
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

  // Accept either "sellall" or "/sellall".
  command = command.replace(/^\/+/, '');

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
