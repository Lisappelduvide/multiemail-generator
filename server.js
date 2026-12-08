/**
 * 零依赖本地静态服务器（Node.js 内置模块），支持打开本地文件夹。
 * 仅用于本地运行 ES Modules 项目，不监听公网地址。
 * 用法：node server.js [port]
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PORT = Number(process.argv[2] || 8765);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

http.createServer((req, res) => {
  const parsed = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (parsed.pathname === '/open-folder') {
    if (req.headers['x-local-app'] !== '1') {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const folder = parsed.searchParams.get('path') || '';
    if (!path.isAbsolute(folder) || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
      res.writeHead(400).end('Invalid folder');
      return;
    }
    try {
      const child = spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore' });
      child.unref();
      res.writeHead(204).end();
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
    return;
  }

  let urlPath;
  try {
    urlPath = decodeURIComponent(parsed.pathname);
  } catch (e) {
    res.writeHead(400).end('Bad request');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.resolve(ROOT, '.' + urlPath);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Server running at http://127.0.0.1:${PORT}/index.html`);
});
