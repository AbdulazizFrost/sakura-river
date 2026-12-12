"""
Local server for recording the game frame by frame.

Serves the game (project root) like serve.py and also accepts
    POST /save?name=<relative path>
whose body is written to <out_dir>/<relative path>. The page (driven from the
browser console, see README.md) steps the game by exactly 1/30 s, renders a
frame and posts it as JPEG, so the footage is smooth whatever the real FPS is.

usage: python tools/reel/capture_server.py <out_dir> [port]
"""
import os
import re
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SAFE = re.compile(r'^[A-Za-z0-9_\-./]+$')


class Handler(SimpleHTTPRequestHandler):
    out_dir = '.'

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_POST(self):
        q = parse_qs(urlparse(self.path).query)
        name = (q.get('name') or [''])[0]
        if not name or not SAFE.match(name) or '..' in name or name.startswith('/'):
            self.send_error(400, 'bad name')
            return
        length = int(self.headers.get('Content-Length', 0))
        data = self.rfile.read(length)
        path = os.path.join(self.out_dir, name)
        os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
        with open(path, 'wb') as f:
            f.write(data)
        self.send_response(200)
        self.send_header('Content-Type', 'text/plain')
        self.end_headers()
        self.wfile.write(b'ok')

    def log_message(self, fmt, *args):
        if self.command == 'POST':
            return
        super().log_message(fmt, *args)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    out_dir = os.path.abspath(sys.argv[1])
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8770
    os.makedirs(out_dir, exist_ok=True)
    Handler.out_dir = out_dir
    httpd = ThreadingHTTPServer(('127.0.0.1', port), partial(Handler, directory=ROOT))
    print(f'serving {ROOT} on http://127.0.0.1:{port}/  ->  saving to {out_dir}', flush=True)
    httpd.serve_forever()


if __name__ == '__main__':
    main()
