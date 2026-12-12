"""Tiny local web server for SAKURA.

Usage:  python serve.py          (then open http://localhost:8000)
        python serve.py 8080     (another port)
        python serve.py --lan    (also reachable from a phone on the same Wi-Fi)
"""
import functools
import http.server
import os
import sys
import webbrowser


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *args):
        pass


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128  # the browser requests all modules at once
    daemon_threads = True


def main():
    ports = [a for a in sys.argv[1:] if a.isdigit()]
    port = int(ports[0]) if ports else 8000
    root = os.path.dirname(os.path.abspath(__file__))
    lan = '--lan' in sys.argv
    httpd = Server(('0.0.0.0' if lan else '127.0.0.1', port), functools.partial(Handler, directory=root))
    url = f'http://localhost:{port}/'
    print(f'SAKURA is running at {url}  (Ctrl+C to stop)')
    if lan:
        import socket
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(('10.255.255.255', 1))
            print(f'On your phone (same Wi-Fi): http://{s.getsockname()[0]}:{port}/')
            s.close()
        except OSError:
            print('On your phone: http://<this computer IP>:%d/' % port)
    if '--no-browser' not in sys.argv:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
