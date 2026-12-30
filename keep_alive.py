"""Lightweight HTTP keep-alive server for 24/7 hosting (e.g. hosting.jchege.tech)."""

import os
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

START_TIME = time.time()


class HealthHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        uptime_seconds = int(time.time() - START_TIME)
        body = (
            f"GM GAIYA WhatsApp Bot is running 24/7!\n"
            f"Uptime: {uptime_seconds} seconds\n"
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        # Silence per-request access logs to keep console clean.
        return


def start_keep_alive() -> None:
    """Start the HTTP health check server in a daemon thread."""
    port = int(os.environ.get("PORT", "8000"))

    def _run():
        try:
            server = HTTPServer(("0.0.0.0", port), HealthHandler)
            print(f"[KEEP-ALIVE] Health server listening on port {port}")
            server.serve_forever()
        except Exception as exc:
            print(f"[KEEP-ALIVE] Could not start health server: {exc}")

    thread = threading.Thread(target=_run, daemon=True)
    thread.start()
