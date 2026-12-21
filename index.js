require('dotenv').config();
const express = require('express');
const session = require('express-session');
const mineflayer = require('mineflayer');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;
const AUTHME_PASSWORD = process.env.AUTHME_PASSWORD;
if (!DASHBOARD_PASSWORD || !SESSION_SECRET) { console.error('Set DASHBOARD_PASSWORD and SESSION_SECRET.'); process.exit(1); }
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use(session({ name:'mc-companion.sid', secret:SESSION_SECRET, resave:false, saveUninitialized:false, cookie:{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',maxAge:28800000} }));

let bot = null, botState = 'offline', lastError = null, reconnectEnabled = false, reconnectTimer = null, reconnectAttempts = 0, authActionSent = false;
function status(){ return {state:botState,username:process.env.BOT_USERNAME||null,server:process.env.MC_HOST||null,lastError}; }
function scheduleReconnect(){ if(!reconnectEnabled || reconnectTimer) return; const delay=Math.min(30000,3000*Math.pow(2,reconnectAttempts++)); botState='reconnecting'; reconnectTimer=setTimeout(()=>{reconnectTimer=null;startBot();},delay); }
function startBot(){
  if(bot && ['connecting','online','logging-in'].includes(botState)) return;
  if(!process.env.MC_HOST || !process.env.BOT_USERNAME){botState='offline';lastError='Set MC_HOST and BOT_USERNAME in hosting environment variables.';return;}
  if(reconnectTimer){clearTimeout(reconnectTimer);reconnectTimer=null;} authActionSent=false;lastError=null;botState='connecting';
  try {
    bot=mineflayer.createBot({host:process.env.MC_HOST,port:Number(process.env.MC_PORT||25565),username:process.env.BOT_USERNAME,auth:'offline',version:process.env.MC_VERSION||'1.21.4'});
    bot.on('login',()=>{botState='logging-in';console.log('Minecraft connection established.');});
    bot.on('spawn',()=>{botState='online';reconnectAttempts=0;console.log('Bot spawned in the world.');});
    bot.on('messagestr',(message)=>{
      if(!AUTHME_PASSWORD || authActionSent) return;
      const messageText=String(message||'').toLowerCase();
      const registerPattern=process.env.AUTHME_REGISTER_REGEX||'(use|type|run|please use) .{0,20}register|register your account|registration required';
      const loginPattern=process.env.AUTHME_LOGIN_REGEX||'(use|type|run|please use) .{0,20}login|please log ?in|login required';
      let action=null; try { if(new RegExp(registerPattern,'i').test(messageText)) action='register'; else if(new RegExp(loginPattern,'i').test(messageText)) action='login'; } catch(e){lastError='Invalid AuthMe regular expression.';console.error(lastError);return;}
      if(!action) return; authActionSent=true;botState='logging-in';
      if(action==='register') bot.chat('/register '+AUTHME_PASSWORD+' '+AUTHME_PASSWORD); else bot.chat('/login '+AUTHME_PASSWORD);
    });
    bot.on('kicked',(reason)=>{lastError='Kicked by server: '+String(reason).slice(0,250);console.error(lastError);});
    bot.on('error',(error)=>{lastError=error.message||'Minecraft connection error';console.error('Minecraft error:',lastError);});
    bot.on('end',()=>{bot=null;botState='offline';console.log('Minecraft connection ended.');scheduleReconnect();});
  } catch(error){bot=null;botState='offline';lastError=error.message;scheduleReconnect();}
}
function stopBot(){reconnectEnabled=false;if(reconnectTimer){clearTimeout(reconnectTimer);reconnectTimer=null;}const old=bot;bot=null;botState='offline';if(old){try{old.quit('Dashboard disconnected the bot');}catch(e){}}}
function requireDashboard(req,res,next){if(req.session&&req.session.authenticated===true)return next();return res.status(401).json({error:'Please sign in to the dashboard.'});}

app.get('/',(req,res)=>res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Minecraft AI Companion</title><style>*{box-sizing:border-box}body{margin:0;background:#10151f;color:#edf2f7;font:16px system-ui;min-height:100vh;display:grid;place-items:center;padding:20px}main{width:min(520px,100%);background:#1b2432;border:1px solid #344154;border-radius:18px;padding:26px}h1{font-size:25px}p{color:#aebbd0}.muted{font-size:13px}input,button{width:100%;padding:13px;border-radius:10px;font:inherit;margin-top:10px}input{background:#101824;border:1px solid #40516a;color:white}button{border:0;background:#7dd3fc;color:#10202b;font-weight:700;cursor:pointer}.secondary{background:#34445a;color:#edf2f7}.status{white-space:pre-line;padding:14px;background:#111b28;border-radius:12px;margin:18px 0}.hidden{display:none}.error{color:#fca5a5;min-height:22px}</style></head><body><main><h1>⛏ Minecraft AI Companion</h1><p class="muted">Private bot control panel</p><section id="login"><p>Sign in with your dashboard password.</p><input id="password" type="password" placeholder="Dashboard password"><button id="loginBtn">Sign in</button><p id="loginError" class="error"></p></section><section id="panel" class="hidden"><div class="status" id="status">Loading…</div><button id="connectBtn">Connect bot</button><button id="disconnectBtn" class="secondary">Disconnect bot</button><button id="logoutBtn" class="secondary">Sign out</button><p id="actionError" class="error"></p></section></main><script>const login=document.getElementById('login'),panel=document.getElementById('panel');async function api(path,options={}){const r=await fetch(path,{...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d}function showPanel(){login.classList.add('hidden');panel.classList.remove('hidden');refresh()}function showLogin(){panel.classList.add('hidden');login.classList.remove('hidden')}async function refresh(){try{const s=await api('/api/status');document.getElementById('status').textContent='Status: '+s.state+'\\nBot: '+(s.username||'not configured')+'\\nServer: '+(s.server||'not configured')+(s.lastError?'\\nNote: '+s.lastError:'')}catch(e){showLogin()}}document.getElementById('loginBtn').onclick=async()=>{const el=document.getElementById('loginError');el.textContent='';try{await api('/api/login',{method:'POST',body:JSON.stringify({password:document.getElementById('password').value})});showPanel()}catch(e){el.textContent=e.message}};document.getElementById('connectBtn').onclick=async()=>{try{await api('/api/connect',{method:'POST'});refresh()}catch(e){document.getElementById('actionError').textContent=e.message}};document.getElementById('disconnectBtn').onclick=async()=>{try{await api('/api/disconnect',{method:'POST'});refresh()}catch(e){document.getElementById('actionError').textContent=e.message}};document.getElementById('logoutBtn').onclick=async()=>{await api('/api/logout',{method:'POST'});showLogin()};api('/api/status').then(showPanel).catch(showLogin);setInterval(()=>{if(!panel.classList.contains('hidden'))refresh()},5000);</script></body></html>`));
app.post('/api/login',(req,res)=>{if(!req.body||req.body.password!==DASHBOARD_PASSWORD)return res.status(401).json({error:'Incorrect password.'});req.session.regenerate(error=>{if(error)return res.status(500).json({error:'Could not create session.'});req.session.authenticated=true;res.json({ok:true});});});
app.post('/api/logout',requireDashboard,(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/status',requireDashboard,(req,res)=>res.json(status()));
app.post('/api/connect',requireDashboard,(req,res)=>{reconnectEnabled=true;reconnectAttempts=0;startBot();res.json({ok:true,status:status()});});
app.post('/api/disconnect',requireDashboard,(req,res)=>{stopBot();res.json({ok:true,status:status()});});
app.listen(PORT,()=>{console.log('Private dashboard listening on port '+PORT);if(process.env.AUTO_CONNECT==='true'){reconnectEnabled=true;startBot();}});
