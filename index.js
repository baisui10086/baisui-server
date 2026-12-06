'use strict';

/**
 * 白穗群管 · Lagrange.OneBot + 自建面板
 * 单进程：下载/拉起 Lagrange，接收 OneBot 事件，提供网页配置。
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const ROOT = process.env.DATA_DIR || __dirname;
const LAG_DIR = path.join(ROOT, 'lagrange');
const BIN = path.join(LAG_DIR, 'lagrange');
const APP = path.join(LAG_DIR, 'appsettings.json');
const TAR = path.join(ROOT, 'lagrange.tar.gz');
const DATA_FILE = path.join(ROOT, 'data.json');
const DL = 'https://github.com/LagrangeDev/Lagrange.Core/releases/download/nightly/Lagrange.OneBot_linux-x64_net9.0_SelfContained.tar.gz';

const PORT = Number(process.env.SERVER_PORT || 3000);
const EVENT_PORT = 3001;
const API_PORT = 3002;
const TOKEN = crypto.randomBytes(16).toString('hex');
const PUBLIC_HOST = process.env.PUBLIC_HOST || '78.154.103.35';

/* ---------- 数据 ---------- */
let data = {};
try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) { data = {}; }
data.key = data.key || crypto.randomBytes(4).toString('hex');
data.welcome = data.welcome || { enabled: true, text: '欢迎 {at} 加入本群！' };
data.keywords = data.keywords || [];
data.admins = data.admins || [];
data.schedules = data.schedules || [];
data.groups = data.groups || [];
function save() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)); }
  catch (e) { log('保存配置失败: ' + e.message); }
}
save();

/* ---------- 日志 ---------- */
const logs = [];
function log() {
  const s = Array.prototype.slice.call(arguments).join(' ');
  const line = '[' + new Date().toISOString().slice(11, 19) + '] ' + s;
  logs.push(line);
  if (logs.length > 400) logs.shift();
  console.log(line);
}

/* ---------- 下载 / 解压 ---------- */
function download(url, dest, cb, depth) {
  depth = depth || 0;
  if (depth > 5) return cb(new Error('重定向过多'));
  https.get(url, { headers: { 'User-Agent': 'baisui-group-bot' } }, (res) => {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      return download(res.headers.location, dest, cb, depth + 1);
    }
    if (res.statusCode !== 200) { res.resume(); return cb(new Error('HTTP ' + res.statusCode)); }
    const f = fs.createWriteStream(dest);
    res.pipe(f);
    f.on('finish', () => f.close(() => cb(null)));
    f.on('error', cb);
  }).on('error', cb);
}

function ensureLagrange(cb) {
  if (fs.existsSync(BIN)) return cb(null);
  fs.mkdirSync(LAG_DIR, { recursive: true });
  log('首次启动：下载 Lagrange（约 36MB）…');
  download(DL, TAR, (err) => {
    if (err) { log('下载失败: ' + err.message); return cb(err); }
    try {
      log('解压 Lagrange…');
      execFileSync('tar', ['-xzf', TAR, '-C', LAG_DIR], { stdio: 'inherit' });
      const src = path.join(LAG_DIR, 'Lagrange.OneBot', 'bin', 'Release', 'net9.0', 'linux-x64', 'publish', 'Lagrange.OneBot');
      if (!fs.existsSync(src)) throw new Error('压缩包内未找到可执行文件');
      fs.copyFileSync(src, BIN);
      fs.chmodSync(BIN, 0o755);
      try { fs.rmSync(path.join(LAG_DIR, 'Lagrange.OneBot'), { recursive: true, force: true }); } catch (e) {}
      try { fs.rmSync(TAR, { force: true }); } catch (e) {}
      log('Lagrange 准备完成');
      cb(null);
    } catch (e) {
      log('解压失败: ' + e.message);
      cb(e);
    }
  });
}

/* ---------- Lagrange 配置 ---------- */
function writeConfig() {
  const cfg = {
    Logging: { LogLevel: { Default: 'Information', Microsoft: 'Warning', 'Microsoft.Hosting.Lifetime': 'Information' } },
    SignServerUrl: 'https://sign.lagrangecore.org/api/sign',
    SignProxyUrl: '',
    MusicSignServerUrl: '',
    Account: { Uin: 0, Password: '', Protocol: 'Linux', AutoReconnect: true, GetOptimumServer: true },
    Message: { IgnoreSelf: true, StringPost: true },
    QrCode: { ConsoleCompatibilityMode: true },
    Implementations: [
      { Type: 'HttpPost', Host: '127.0.0.1', Port: EVENT_PORT, Suffix: '/onebot', HeartBeatEnable: false, AccessToken: TOKEN },
      { Type: 'Http', Host: '127.0.0.1', Port: API_PORT, AccessToken: TOKEN }
    ]
  };
  fs.writeFileSync(APP, JSON.stringify(cfg, null, 2));
}

/* ---------- 进程 ---------- */
let lag = null;
let lagAlive = false;
let stopping = false;

function startLagrange() {
  if (process.env.SKIP_LAGRANGE === '1') { log('SKIP_LAGRANGE=1，跳过 Lagrange'); return; }
  if (!fs.existsSync(BIN)) { log('Lagrange 未安装，跳过启动'); return; }
  if (lagAlive) return;
  writeConfig();
  log('启动 Lagrange…');
  try {
    lag = spawn(BIN, [], { cwd: LAG_DIR, env: process.env });
  } catch (e) {
    log('启动失败: ' + e.message);
    return;
  }
  lagAlive = true;
  const onData = (d) => {
    d.toString().split(/\r?\n/).forEach((l) => {
      if (!l.trim()) return;
      const line = '[LAG] ' + l;
      logs.push(line);
      if (logs.length > 400) logs.shift();
      console.log(line);
    });
  };
  lag.stdout.on('data', onData);
  lag.stderr.on('data', onData);
  lag.on('error', (e) => { log('Lagrange 进程错误: ' + e.message); lagAlive = false; });
  lag.on('exit', (code) => {
    lagAlive = false;
    if (stopping) return;
    log('Lagrange 退出 (code=' + code + ')，5 秒后重启');
    setTimeout(startLagrange, 5000);
  });
}

function bootLagrange() {
  if (process.env.SKIP_LAGRANGE === '1') { log('SKIP_LAGRANGE=1，跳过 Lagrange'); return; }
  ensureLagrange((err) => {
    if (err) {
      log('Lagrange 准备失败，10 分钟后重试');
      setTimeout(bootLagrange, 600000);
      return;
    }
    startLagrange();
  });
}

process.on('SIGTERM', () => { stopping = true; if (lag) lag.kill('SIGTERM'); process.exit(0); });
process.on('SIGINT', () => { stopping = true; if (lag) lag.kill('SIGTERM'); process.exit(0); });
process.on('uncaughtException', (e) => log('未捕获异常: ' + (e && e.stack || e)));
process.on('unhandledRejection', (e) => log('未处理的 Promise: ' + (e && e.stack || e)));

/* ---------- OneBot API ---------- */
function api(action, params) {
  return new Promise((resolve) => {
    const body = JSON.stringify(params || {});
    const req = http.request({
      host: '127.0.0.1', port: API_PORT,
      path: '/' + action + '?access_token=' + encodeURIComponent(TOKEN),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => b += c);
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({ status: 'bad', raw: b }); } });
    });
    req.on('error', () => resolve({ status: 'offline' }));
    req.setTimeout(8000, () => { try { req.destroy(); } catch (e) {} });
    req.write(body);
    req.end();
  });
}

let loggedIn = false;
let selfId = 0;
let failCount = 0;

async function pollLogin() {
  const r = await api('get_login_info');
  if (r && r.status === 'ok' && r.data && r.data.user_id) {
    if (!loggedIn) {
      loggedIn = true;
      selfId = r.data.user_id;
      log('QQ 已登录: ' + selfId + ' (' + (r.data.nickname || '') + ')');
      refreshGroups();
    }
    failCount = 0;
  } else {
    failCount++;
    if (failCount >= 3 && loggedIn) {
      loggedIn = false;
      log('QQ 连接断开，等待重连');
    }
  }
}
setInterval(pollLogin, 8000);

async function refreshGroups() {
  const r = await api('get_group_list');
  if (r && r.status === 'ok' && Array.isArray(r.data)) {
    data.groups = r.data.map((g) => ({
      group_id: g.group_id,
      group_name: g.group_name,
      member_count: g.member_count,
      max_member_count: g.max_member_count
    }));
    save();
    log('群列表已更新: ' + data.groups.length + ' 个群');
  }
}
setInterval(() => { if (loggedIn) refreshGroups(); }, 300000);

/* ---------- 群管逻辑 ---------- */
function cqAt(id) { return '[CQ:at,qq=' + id + ']'; }
function sendGroup(groupId, message) { return api('send_group_msg', { group_id: Number(groupId), message: String(message) }); }
function isAdmin(evt) {
  const role = evt.sender && evt.sender.role;
  return role === 'owner' || role === 'admin' || data.admins.map(String).indexOf(String(evt.user_id)) >= 0;
}

async function handleEvent(evt) {
  if (!evt || !evt.post_type) return;

  if (evt.post_type === 'notice' && evt.notice_type === 'group_increase') {
    if (data.welcome.enabled) {
      const text = String(data.welcome.text)
        .replace(/\{at\}/g, cqAt(evt.user_id))
        .replace(/\{group\}/g, String(evt.group_id));
      sendGroup(evt.group_id, text);
      log('入群欢迎: 群 ' + evt.group_id + ' / QQ ' + evt.user_id);
    }
    return;
  }

  if (evt.post_type !== 'message' || evt.message_type !== 'group') return;
  const text = String(evt.raw_message || '').trim();
  if (!text) return;
  if (String(evt.user_id) === String(selfId)) return;

  if (/^#?(帮助|菜单|help)$/i.test(text)) {
    sendGroup(evt.group_id,
      '白穗群管指令：\n' +
      '#帮助 / 菜单\n' +
      '#禁言 @某人 10（管理员，单位分钟）\n' +
      '#解禁 @某人\n' +
      '#公告 内容（管理员）');
    return;
  }

  if (/^#禁言\s/.test(text)) {
    if (!isAdmin(evt)) return sendGroup(evt.group_id, '只有群管理才能用这个指令');
    const m = text.match(/\[CQ:at,qq=(\d+)\]/);
    const mm = text.match(/\s(\d+)\s*$/);
    const minutes = Math.min(Math.max(parseInt(mm ? mm[1] : '10', 10), 1), 43200);
    if (!m) return sendGroup(evt.group_id, '用法：#禁言 @某人 10');
    await api('set_group_ban', { group_id: Number(evt.group_id), user_id: Number(m[1]), duration: minutes * 60 });
    sendGroup(evt.group_id, '已禁言 ' + m[1] + ' ' + minutes + ' 分钟');
    log('禁言 ' + m[1] + ' ' + minutes + ' 分钟 (群 ' + evt.group_id + ')');
    return;
  }

  if (/^#解禁\s/.test(text)) {
    if (!isAdmin(evt)) return sendGroup(evt.group_id, '只有群管理才能用这个指令');
    const m = text.match(/\[CQ:at,qq=(\d+)\]/);
    if (!m) return sendGroup(evt.group_id, '用法：#解禁 @某人');
    await api('set_group_ban', { group_id: Number(evt.group_id), user_id: Number(m[1]), duration: 0 });
    sendGroup(evt.group_id, '已解除 ' + m[1] + ' 的禁言');
    log('解禁 ' + m[1] + ' (群 ' + evt.group_id + ')');
    return;
  }

  if (/^#公告\s/.test(text)) {
    if (!isAdmin(evt)) return sendGroup(evt.group_id, '只有群管理才能用这个指令');
    const msg = text.replace(/^#公告\s*/, '');
    if (msg) { sendGroup(evt.group_id, msg); log('手动公告: 群 ' + evt.group_id); }
    return;
  }

  if (text.charAt(0) === '#') return;

  for (const kw of data.keywords) {
    if (!kw || !kw.match) continue;
    const hit = kw.exact ? text === kw.match : text.indexOf(kw.match) >= 0;
    if (hit) { sendGroup(evt.group_id, kw.reply); break; }
  }
}

/* ---------- 定时公告 ---------- */
const fired = new Set();
function tick() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const hm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  const day = d.toISOString().slice(0, 10);
  for (const s of data.schedules) {
    if (!s || !s.group || !s.time || !s.text) continue;
    if (s.time !== hm) continue;
    const key = day + ' ' + hm + ' ' + s.group + ' ' + s.text;
    if (fired.has(key)) continue;
    fired.add(key);
    sendGroup(s.group, s.text);
    log('定时公告: 群 ' + s.group + ' ' + hm);
  }
  if (fired.size > 1000) fired.clear();
}
setInterval(tick, 20000);

/* ---------- 事件接收（OneBot HttpPost） ---------- */
http.createServer((req, res) => {
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  let b = '';
  let size = 0;
  req.on('data', (c) => { size += c.length; if (size > 2e6) return req.destroy(); b += c; });
  req.on('end', () => {
    res.writeHead(204);
    res.end();
    try { handleEvent(JSON.parse(b)); } catch (e) { log('事件解析失败: ' + e.message); }
  });
}).listen(EVENT_PORT, '127.0.0.1', () => log('事件端口 ' + EVENT_PORT + ' 已监听'));

/* ---------- 面板 ---------- */
function json(res, obj, code) {
  res.writeHead(code || 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, cb) {
  let b = '';
  let size = 0;
  req.on('data', (c) => { size += c.length; if (size > 1e6) return req.destroy(); b += c; });
  req.on('end', () => { try { cb(JSON.parse(b || '{}')); } catch (e) { cb(null); } });
}

function authed(req, u) {
  if (u.searchParams.get('key') === data.key) return true;
  const c = req.headers.cookie || '';
  return c.split(';').some((x) => x.trim() === 'k=' + data.key);
}

const PAGE = String.raw`<!DOCTYPE html>
<html lang="zh-CN" translate="no">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>白穗群管</title>
<style>
*{box-sizing:border-box}
:root{--bg:#0a0e14;--card:#111823;--line:#1f2a3a;--txt:#e6eef8;--muted:#7d8ea6;--mint:#5ee0b5;--red:#ff7d7d;--blue:#5aa8ff}
body{margin:0;background:radial-gradient(900px 500px at 15% 0%,#10222b,#0a0e14 62%);color:var(--txt);font:14px/1.6 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;min-height:100vh}
header{display:flex;align-items:center;gap:12px;padding:16px 24px;border-bottom:1px solid var(--line);position:sticky;top:0;background:rgba(10,14,20,.92);z-index:5}
.logo{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,#7cf0c6,#5aa8ff);color:#04150f;display:grid;place-items:center;font-weight:800;font-size:17px}
h1{font-size:15px;margin:0;letter-spacing:.3px}
p.sub{font-size:10px;color:var(--muted);letter-spacing:1.2px;margin:2px 0 0}
.chip{margin-left:auto;font-size:11px;padding:5px 11px;border:1px solid var(--line);border-radius:99px;color:var(--muted)}
.chip.on{color:var(--mint);border-color:rgba(94,224,181,.4);background:rgba(94,224,181,.08)}
main{max-width:920px;margin:0 auto;padding:18px 16px 60px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin-bottom:12px}
.k{font-size:12px;font-weight:600;color:#cfe0f2}
.hint{font-size:11px;color:var(--muted);margin-top:4px}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}
.stats .card{margin:0;padding:12px 14px}
.v{font-size:18px;font-weight:700;margin-top:6px}
.qrwrap{display:flex;justify-content:center;padding:12px 0}
#qr{width:220px;height:220px;object-fit:contain;background:#fff;border-radius:10px;padding:6px}
.tabs{display:flex;gap:8px;margin:6px 0 12px}
.tabs button{background:transparent;border:1px solid var(--line);color:var(--muted);padding:7px 14px;border-radius:99px;font-size:12px;cursor:pointer}
.tabs button.on{background:var(--mint);color:#04150f;border-color:transparent;font-weight:700}
.tab{display:none}.tab.on{display:block}
textarea,input{width:100%;background:#0b121b;border:1px solid var(--line);color:var(--txt);border-radius:10px;padding:10px 12px;font:12px/1.6 inherit;outline:none;box-sizing:border-box;margin-top:8px}
textarea:focus,input:focus{border-color:rgba(94,224,181,.45)}
.row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}
.sw{position:relative;width:42px;height:24px;flex:none}
.sw input{opacity:0;width:0;height:0;margin:0}
.sw i{position:absolute;inset:0;background:#223043;border-radius:99px;transition:.2s;cursor:pointer}
.sw i:after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#8fa3bb;transition:.2s}
.sw input:checked+i{background:var(--mint)}
.sw input:checked+i:after{left:21px;background:#04150f}
.inline{display:flex;gap:8px;margin-top:8px}
.inline input{flex:1;margin:0}
button.act{background:var(--mint);color:#04150f;border:0;border-radius:10px;padding:0 16px;font-weight:700;cursor:pointer;font-size:12px;flex:none}
.save{width:100%;height:44px;border:0;border-radius:12px;background:linear-gradient(135deg,#7cf0c6,#5aa8ff);color:#04150f;font-weight:800;font-size:14px;cursor:pointer;margin-top:6px}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:500}
pre{white-space:pre-wrap;word-break:break-all;font:11px/1.6 Consolas,monospace;color:#a9bdd6;max-height:440px;overflow:auto;margin:0}
.toast{position:fixed;right:20px;bottom:20px;background:#16212f;border:1px solid var(--line);color:var(--mint);padding:10px 16px;border-radius:10px;font-size:12px;opacity:0;transition:.25s}
.toast.on{opacity:1}
@media(max-width:640px){.stats{grid-template-columns:repeat(2,1fr)}}
</style>
</head>
<body>
<header>
  <div class="logo">穗</div>
  <div><h1>白穗群管</h1><p>QQ GROUP BOT · ONEBOT 11</p></div>
  <div class="chip" id="chip">连接中</div>
</header>
<main>
  <section class="card" id="login">
    <div class="k">扫码登录 QQ</div>
    <div class="qrwrap"><img id="qr" src="/qr.png" alt="登录二维码"></div>
    <p class="hint">用手机 QQ 扫码，勾选「下次登录无需确认」。二维码每 3 秒自动刷新，过期请等下一张。</p>
  </section>

  <section class="stats">
    <div class="card"><div class="k">QQ 账号</div><div class="v" id="self">未登录</div></div>
    <div class="card"><div class="k">群数量</div><div class="v" id="gcount">0</div></div>
    <div class="card"><div class="k">内存占用</div><div class="v" id="rss">—</div></div>
    <div class="card"><div class="k">运行时长</div><div class="v" id="up">—</div></div>
  </section>

  <nav class="tabs">
    <button class="on" data-t="config">群管配置</button>
    <button data-t="groups">群列表</button>
    <button data-t="logs">运行日志</button>
  </nav>

  <section class="tab on" id="tab-config">
    <div class="card">
      <div class="row">
        <div><div class="k">入群欢迎</div><div class="hint">变量：{at} 新人，{group} 群号</div></div>
        <label class="sw"><input type="checkbox" id="welcomeOn"><i></i></label>
      </div>
      <textarea id="welcomeText" rows="2" placeholder="欢迎 {at} 加入本群！"></textarea>
    </div>

    <div class="card">
      <div class="k">关键词回复</div>
      <div class="hint">每行一条：关键词=回复内容</div>
      <textarea id="keywords" rows="5" placeholder="你好=你好呀&#10;下载=请看群公告"></textarea>
    </div>

    <div class="card">
      <div class="k">额外管理员</div>
      <div class="hint">QQ 号，逗号或换行分隔；群主、管理员默认可用</div>
      <textarea id="admins" rows="2" placeholder="10001, 10002"></textarea>
    </div>

    <div class="card">
      <div class="k">定时公告</div>
      <div class="hint">每行：群号 HH:MM 内容（北京时间）</div>
      <textarea id="schedules" rows="3" placeholder="123456789 08:00 早上好，记得签到"></textarea>
    </div>

    <div class="card">
      <div class="k">手动发消息</div>
      <div class="hint">测试用，发到指定群</div>
      <div class="inline"><input id="sendGroup" placeholder="群号"><input id="sendText" placeholder="内容"><button class="act" id="sendBtn">发送</button></div>
    </div>

    <button class="save" id="save">保存配置</button>
  </section>

  <section class="tab" id="tab-groups">
    <div class="card">
      <table id="gtable"><thead><tr><th>群号</th><th>群名</th><th>人数</th></tr></thead><tbody></tbody></table>
    </div>
  </section>

  <section class="tab" id="tab-logs">
    <div class="card"><pre id="logbox">加载中…</pre></div>
  </section>
</main>
<div class="toast" id="toast"></div>

<script>
var $ = function(id){ return document.getElementById(id); };
var lastSig = '';
function fmt(sec){
  sec = Math.floor(sec || 0);
  var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h > 0) return h + ' 小时 ' + m + ' 分';
  return m + ' 分';
}
function toast(msg){
  var t = $('toast'); t.textContent = msg; t.className = 'toast on';
  setTimeout(function(){ t.className = 'toast'; }, 1800);
}
function renderGroups(gs){
  var tb = $('gtable').querySelector('tbody');
  tb.innerHTML = '';
  gs.forEach(function(g){
    var tr = document.createElement('tr');
    [g.group_id, g.group_name, g.member_count + '/' + g.max_member_count].forEach(function(v){
      var td = document.createElement('td'); td.textContent = v; tr.appendChild(td);
    });
    tb.appendChild(tr);
  });
}
async function refresh(){
  try{
    var s = await (await fetch('/api/status')).json();
    $('chip').textContent = s.loggedIn ? '已登录' : '等待扫码';
    $('chip').className = 'chip' + (s.loggedIn ? ' on' : '');
    $('self').textContent = s.loggedIn ? s.selfId : '未登录';
    $('gcount').textContent = s.groups ? s.groups.length : 0;
    $('rss').textContent = s.rss + ' MB';
    $('up').textContent = fmt(s.uptime);
    $('login').style.display = s.loggedIn ? 'none' : 'block';
    if (!s.loggedIn) $('qr').src = '/qr.png?t=' + Date.now();
    $('logbox').textContent = (s.logs || []).join('\n');
    var sig = JSON.stringify(s.groups || []);
    if (sig !== lastSig){ lastSig = sig; renderGroups(s.groups || []); }
  }catch(e){}
}
async function loadCfg(){
  try{
    var c = await (await fetch('/api/config')).json();
    $('welcomeOn').checked = !!c.welcome.enabled;
    $('welcomeText').value = c.welcome.text;
    $('keywords').value = (c.keywords || []).map(function(k){ return k.match + '=' + k.reply; }).join('\n');
    $('admins').value = (c.admins || []).join(', ');
    $('schedules').value = (c.schedules || []).map(function(s){ return s.group + ' ' + s.time + ' ' + s.text; }).join('\n');
  }catch(e){}
}
function parseKeywords(){
  return $('keywords').value.split('\n').map(function(line){
    var i = line.indexOf('=');
    if (i <= 0) return null;
    return { match: line.slice(0, i).trim(), reply: line.slice(i + 1).trim(), exact: false };
  }).filter(function(k){ return k && k.match && k.reply; });
}
function parseSchedules(){
  return $('schedules').value.split('\n').map(function(line){
    var m = line.match(/^(\d+)\s+(\d{1,2}:\d{2})\s+(.+)$/);
    if (!m) return null;
    var t = m[2].split(':');
    return { group: m[1], time: t[0].padStart(2, '0') + ':' + t[1], text: m[3].trim() };
  }).filter(Boolean);
}
async function saveCfg(){
  var body = {
    welcome: { enabled: $('welcomeOn').checked, text: $('welcomeText').value },
    keywords: parseKeywords(),
    admins: $('admins').value.split(/[,\s]+/).filter(Boolean),
    schedules: parseSchedules()
  };
  var r = await (await fetch('/api/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  toast(r.ok ? '已保存' : '保存失败');
}
document.querySelectorAll('.tabs button').forEach(function(b){
  b.addEventListener('click', function(){
    document.querySelectorAll('.tabs button').forEach(function(x){ x.classList.toggle('on', x === b); });
    document.querySelectorAll('.tab').forEach(function(t){ t.classList.remove('on'); });
    $('tab-' + b.dataset.t).classList.add('on');
  });
});
$('save').addEventListener('click', saveCfg);
$('sendBtn').addEventListener('click', async function(){
  var group = $('sendGroup').value.trim(), text = $('sendText').value.trim();
  if (!group || !text) return toast('群号和内容都要填');
  var r = await (await fetch('/api/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group: group, text: text }) })).json();
  toast(r.ok ? '已发送' : '发送失败');
});
loadCfg();
refresh();
setInterval(refresh, 3000);
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }

    if (!authed(req, u)) {
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><body style="background:#0a0e14;color:#c9d6e5;font-family:system-ui;padding:48px;line-height:1.8"><h2>需要访问密钥</h2><p>面板密钥在服务器控制台日志里，搜索 <code>panel</code> 或 <code>?key=</code>。</p></body>');
    }

    if (u.searchParams.get('key') === data.key) {
      res.setHeader('Set-Cookie', 'k=' + data.key + '; Path=/; HttpOnly; Max-Age=2592000; SameSite=Lax');
    }

    if (u.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(PAGE);
    }

    if (u.pathname === '/qr.png') {
      const q = path.join(LAG_DIR, 'qr-0.png');
      if (fs.existsSync(q)) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return fs.createReadStream(q).pipe(res);
      }
      res.writeHead(404, { 'Cache-Control': 'no-store' });
      return res.end('no qr');
    }

    if (u.pathname === '/api/status') {
      return json(res, {
        loggedIn: loggedIn,
        selfId: selfId,
        lagrangeAlive: lagAlive,
        uptime: process.uptime(),
        rss: Math.round(process.memoryUsage().rss / 1048576),
        groups: data.groups,
        logs: logs.slice(-100)
      });
    }

    if (u.pathname === '/api/config') {
      if (req.method === 'GET') {
        return json(res, { welcome: data.welcome, keywords: data.keywords, admins: data.admins, schedules: data.schedules });
      }
      if (req.method === 'POST') {
        return readBody(req, (b) => {
          if (!b) return json(res, { ok: false, error: 'bad json' }, 400);
          if (b.welcome) {
            data.welcome = {
              enabled: !!b.welcome.enabled,
              text: String(b.welcome.text || '').slice(0, 500)
            };
          }
          if (Array.isArray(b.keywords)) {
            data.keywords = b.keywords.slice(0, 100).map((k) => ({
              match: String(k.match || '').slice(0, 50),
              reply: String(k.reply || '').slice(0, 500),
              exact: !!k.exact
            })).filter((k) => k.match && k.reply);
          }
          if (Array.isArray(b.admins)) data.admins = b.admins.slice(0, 50).map(String);
          if (Array.isArray(b.schedules)) {
            data.schedules = b.schedules.slice(0, 50).map((s) => ({
              group: String(s.group || ''),
              time: String(s.time || ''),
              text: String(s.text || '').slice(0, 500)
            })).filter((s) => s.group && /^\d{2}:\d{2}$/.test(s.time) && s.text);
          }
          save();
          log('群管配置已更新');
          return json(res, { ok: true });
        });
      }
    }

    if (u.pathname === '/api/test' && req.method === 'POST') {
      return readBody(req, async (b) => {
        if (!b || !b.group || !b.text) return json(res, { ok: false }, 400);
        const r = await sendGroup(b.group, b.text);
        return json(res, { ok: !!(r && (r.status === 'ok' || r.status === 'async')), raw: r });
      });
    }

    res.writeHead(404);
    res.end('not found');
  } catch (e) {
    log('请求异常: ' + e.message);
    try { res.writeHead(500); res.end('error'); } catch (x) {}
  }
});

server.listen(PORT, '0.0.0.0', () => {
  log('========================================');
  log('白穗群管已启动');
  log('面板: http://' + PUBLIC_HOST + ':' + PORT + '/?key=' + data.key);
  log('========================================');
  bootLagrange();
});
