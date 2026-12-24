"""The bridge over HTTP, to develop the UI in a browser with 'ng serve'.

    python -m tests.dev_bridge

It listens only on this machine and accepts only JSON, so another page open in the browser
cannot send it commands without a CORS permission, which is never given.
"""
import sys

from bottle import Bottle, HTTPResponse, request, run

from host.app_tool import AppTool
from host.bridge import Bridge
from host.session import Host
from tools import TOOLS
from tools.project_import import ImportTool

PORT = 4311

app = Bottle()
bridge = Bridge(Host(), [AppTool, ImportTool, *TOOLS])


@app.post("/bridge/<method:re:call|progress|cancel>")
def handle(method):
    if request.content_type.split(";")[0] != "application/json":
        raise HTTPResponse(status=415)
    return {"result": getattr(bridge, method)(*request.json)}


if __name__ == "__main__":
    from socketserver import ThreadingMixIn
    from wsgiref.simple_server import WSGIServer

    class ThreadingServer(ThreadingMixIn, WSGIServer):
        daemon_threads = True

    run(app, host="127.0.0.1", port=int(sys.argv[1]) if len(sys.argv) > 1 else PORT,
        server_class=ThreadingServer, quiet=True)
