"""零依赖本地静态服务（Python 3 标准库），支持打开本地文件夹。

用法：python server.py [port]
仅监听 127.0.0.1，不对外网开放。
"""
import os
import sys
import subprocess
import urllib.parse
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/open-folder':
            # 仅接受本应用页面发起的请求，避免被其他站点触发
            if self.headers.get('X-Local-App') != '1':
                self.send_error(403, 'Forbidden')
                return
            params = urllib.parse.parse_qs(parsed.query)
            folder = params.get('path', [''])[0]
            if not os.path.isabs(folder) or not os.path.isdir(folder):
                self.send_error(400, 'Invalid folder')
                return
            try:
                if hasattr(os, 'startfile'):
                    os.startfile(folder)  # Windows：在资源管理器中打开
                else:
                    subprocess.Popen(['explorer', folder])
                self.send_response(204)
                self.end_headers()
            except Exception as exc:
                self.send_error(500, str(exc))
            return
        return super().do_GET()

    def log_message(self, fmt, *args):
        pass


if __name__ == '__main__':
    print(f'Server running at http://127.0.0.1:{PORT}/index.html')
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
