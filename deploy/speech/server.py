"""A small OpenAI-shaped speech server for classroom narration.

OpenMAIC's `openai-tts` provider posts {model, input, voice, response_format}
to /v1/audio/speech and takes the audio format from the response's content
type, so a voice server is all this needs to be.

Two backends render behind that one shape:

- **Deepgram Aura** (`DEEPGRAM_API_KEY`), a hosted neural voice, when a key is
  present. It returns MP3.
- **Piper**, on this machine, always available and unbilled. It returns WAV.

Deepgram is preferred because the voice is better; Piper is the fallback so a
Deepgram outage or a spent balance cannot stop a classroom mid-narration.
"""

import json
import os
import subprocess
import tempfile
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PIPER = "/opt/piper/piper"
MODEL = os.environ.get("PIPER_MODEL", "/voices/en_US-lessac-medium.onnx")
PORT = int(os.environ.get("PORT", "5050"))
MAX_INPUT = 8_000
TIMEOUT_SECONDS = 180

DEEPGRAM_API_KEY = os.environ.get("DEEPGRAM_API_KEY", "").strip()
DEEPGRAM_MODEL = os.environ.get("DEEPGRAM_MODEL", "aura-2-thalia-en").strip()
BACKEND = os.environ.get("SPEECH_BACKEND", "deepgram" if DEEPGRAM_API_KEY else "piper").strip()


def render_deepgram(text):
    """One Aura request. Raises on any refusal so the caller can fall back."""
    request = urllib.request.Request(
        f"https://api.deepgram.com/v1/speak?model={DEEPGRAM_MODEL}",
        data=json.dumps({"text": text}).encode("utf-8"),
        headers={
            "Authorization": f"Token {DEEPGRAM_API_KEY}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        return response.read(), response.headers.get_content_type() or "audio/mpeg"


def render_piper(text):
    handle, path = tempfile.mkstemp(suffix=".wav")
    os.close(handle)
    try:
        run = subprocess.run(
            [PIPER, "--model", MODEL, "--output_file", path],
            input=text.encode("utf-8"),
            capture_output=True,
            timeout=TIMEOUT_SECONDS,
        )
        if run.returncode != 0:
            raise RuntimeError(run.stderr.decode("utf-8", "replace")[:300] or "piper failed")
        with open(path, "rb") as audio:
            return audio.read(), "audio/wav"
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def synthesize(text):
    """Deepgram first, Piper if it refuses; returns (audio, content_type, engine)."""
    if BACKEND == "deepgram" and DEEPGRAM_API_KEY:
        try:
            audio, content_type = render_deepgram(text)
            return audio, content_type, "deepgram"
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError) as error:
            note = getattr(error, "reason", None) or error
            print(f"deepgram refused ({note}); using piper", flush=True)
    audio, content_type = render_piper(text)
    return audio, content_type, "piper"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # keep the container log quiet
        pass

    def send_json(self, status, body):
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path.startswith("/health"):
            return self.send_json(
                200,
                {
                    "status": "ok",
                    "backend": BACKEND,
                    "deepgram": bool(DEEPGRAM_API_KEY),
                    "model": DEEPGRAM_MODEL if BACKEND == "deepgram" else MODEL,
                },
            )
        if self.path.startswith("/v1/models"):
            return self.send_json(
                200, {"object": "list", "data": [{"id": "tts-1", "object": "model"}]}
            )
        if self.path == "/":
            return self.send_json(200, {"service": "atheniq-speech"})
        self.send_json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        if not self.path.rstrip("/").endswith("/audio/speech"):
            return self.send_json(404, {"error": {"message": "not found"}})
        length = int(self.headers.get("content-length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            return self.send_json(400, {"error": {"message": "the body is not JSON"}})
        text = str(body.get("input") or "").strip()
        if not text:
            return self.send_json(400, {"error": {"message": "input is required"}})
        if len(text) > MAX_INPUT:
            return self.send_json(
                413, {"error": {"message": f"input is longer than {MAX_INPUT} characters"}}
            )

        try:
            audio, content_type, engine = synthesize(text)
        except subprocess.TimeoutExpired:
            return self.send_json(504, {"error": {"message": "synthesis timed out"}})
        except Exception as error:
            return self.send_json(502, {"error": {"message": str(error)[:300]}})

        self.send_response(200)
        self.send_header("content-type", content_type)
        self.send_header("x-speech-engine", engine)
        self.send_header("content-length", str(len(audio)))
        self.end_headers()
        self.wfile.write(audio)


if __name__ == "__main__":
    print(f"atheniq-speech on :{PORT} — backend {BACKEND}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
