#!/usr/bin/env python3
"""
The app's decision model in shadow, with laya (https://github.com/NandhaKishorM/laya) behind it.

The app asks (src/core/decisions.ts):
    POST /decide  {"task": "...", "text": "...", "choices": [{"id": "...", "label": "..."}]}
and expects:
    {"choice": "<id>" | null, "route": "auto" | "review", "confidence": 0.0-1.0}

laya answers a "choice" question with `choice`, `route` ("review" when it abstains or is unsure) and
`answer_confidence`. Nothing here acts on the answer: the app only logs it next to its own rule.

On this computer laya is shared by every local project in ~/.local/share/laya (see its README), CPU only, run by
the user service `laya-decider`. To set it up elsewhere:
    python3 -m venv ~/.local/share/laya/venv
    ~/.local/share/laya/venv/bin/python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
    ~/.local/share/laya/venv/bin/python -m pip install -U laya
    HF_HOME=~/.local/share/laya/hf ~/.local/share/laya/venv/bin/python scripts/laya-decider.py [port]   (default 8765)
Then set "deciderUrl": "http://127.0.0.1:8765/decide" in ~/.config/softdev-manager/config.json.
"""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import laya  # noqa: E402  (installed in the venv above)

AGENT = laya.Agent()


def decide(question):
    choices = question.get("choices") or []
    criteria = {choice["id"]: choice.get("label") or choice["id"] for choice in choices}
    out = AGENT.predict(question.get("text", ""), {
        "decision": {"type": "choice", "instructions": question.get("task") or "Which of these is it?", "criteria": criteria},
    })
    answer = out["answers"]["decision"]
    choice = answer.get("choice")
    return {
        "choice": choice if choice in criteria else None,
        "route": "auto" if answer.get("route") == "auto" and choice in criteria else "review",
        "confidence": answer.get("answer_confidence"),
    }


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        if self.path != "/decide":
            self.send_error(404)
            return
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
            reply = decide(body)
            status = 200
        except Exception as error:  # the app logs the error and treats it as an abstention
            reply, status = {"choice": None, "route": "review", "error": str(error)}, 500
        data = json.dumps(reply).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
