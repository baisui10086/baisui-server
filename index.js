const http = require('http');
const os = require('os');

const port = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
const startedAt = new Date();

function page() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>白穗的服务器</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(1200px 600px at 20% 0%,#123 0%,#070a12 60%),#05070c;color:#e8f0ff;font:16px/1.6 "Segoe UI",system-ui,sans-serif}
.card{padding:40px 44px;border-radius:24px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(18px);box-shadow:0 30px 80px rgba(0,0,0,.45)}
h1{margin:0 0 6px;font-size:30px;letter-spacing:.5px}
p{margin:4px 0;color:#a9b8d6}
b{color:#7ef0c8}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#3ef0a0;box-shadow:0 0 12px #3ef0a0;margin-right:8px}
code{background:rgba(255,255,255,.08);padding:2px 6px;border-radius:6px}
</style>
</head>
<body>
<div class="card">
<h1><span class="dot"></span>白穗的服务器</h1>
<p>运行正常 · Node.js <b>${process.version}</b></p>
<p>已运行 <b>${Math.floor((Date.now() - startedAt) / 1000)}s</b> · 端口 <b>${port}</b></p>
<p>主机 <b>${os.hostname()}</b></p>
<p>现在时间 <b>${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</b></p>
<p style="margin-top:18px;font-size:13px">健康检查 <code>/api/status</code></p>
</div>
</body>
</html>`;
}

http.createServer((req, res) => {
  if (req.url && req.url.startsWith('/api/status')) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, service: 'baisui-server', node: process.version, uptimeSec: Math.floor(process.uptime()), port, time: new Date().toISOString() }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(page());
}).listen(port, '0.0.0.0', () => console.log('baisui-server listening on ' + port));
