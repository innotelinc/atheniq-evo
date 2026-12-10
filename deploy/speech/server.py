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

A request names its voice in the OpenAI vocabulary (`alloy`, `onyx`, …), so the
server translates that to an Aura model: one endpoint can speak in several
voices, and the deployment picks between them by naming a different voice.
`DEEPGRAM_VOICES` overrides or extends the built-in table.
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

# What a tts-1 request's voice means here. The classroom always asks for one of
# these, so the voice a run narrates in is chosen in the deployment's speech slot.
DEFAULT_VOICES = {
    "alloy": "aura-2-thalia-en",
    "echo": "aura-2-orpheus-en",
    "fable": "aura-2-andromeda-en",
    "onyx": "aura-2-arcas-en",
    "nova": "aura-2-helena-en",
    "shimmer": "aura-2-cora-en",
}


def voice_map():
    """The built-in table, with `DEEPGRAM_VOICES=alloy=…,onyx=…` laid over it."""
    mapping = dict(DEFAULT_VOICES)
    for pair in os.environ.get("DEEPGRAM_VOICES", "").split(","):
        name, _, model = pair.partition("=")
        if name.strip() and model.strip():
            mapping[name.strip()] = model.strip()
    return mapping


VOICES = voice_map()


def model_for(voice):
    """The Aura model a request's voice names: an Aura id, a table entry, else the default."""
    wanted = (voice or "").strip()
    if wanted.startswith("aura-"):
        return wanted
    return VOICES.get(wanted, DEEPGRAM_MODEL)


def render_deepgram(text, model=DEEPGRAM_MODEL):
    """One Aura request. Raises on any refusal so the caller can fall back."""
    request = urllib.request.Request(
        f"https://api.deepgram.com/v1/speak?model={model}",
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


def synthesize(text, voice=None):
    """Deepgram first, Piper if it refuses; returns (audio, content_type, engine, voice)."""
    model = model_for(voice)
    if BACKEND == "deepgram" and DEEPGRAM_API_KEY:
        try:
            audio, content_type = render_deepgram(text, model)
            return audio, content_type, "deepgram", model
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError) as error:
            note = getattr(error, "reason", None) or error
            print(f"deepgram refused ({note}); using piper", flush=True)
    audio, content_type = render_piper(text)
    return audio, content_type, "piper", model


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
                    "voices": VOICES if BACKEND == "deepgram" else {},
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
            audio, content_type, engine, voice = synthesize(text, body.get("voice"))
        except subprocess.TimeoutExpired:
            return self.send_json(504, {"error": {"message": "synthesis timed out"}})
        except Exception as error:
            return self.send_json(502, {"error": {"message": str(error)[:300]}})

        self.send_response(200)
        self.send_header("content-type", content_type)
        self.send_header("x-speech-engine", engine)
        self.send_header("x-speech-voice", voice)
        self.send_header("content-length", str(len(audio)))
        self.end_headers()
        self.wfile.write(audio)


if __name__ == "__main__":
    print(f"atheniq-speech on :{PORT} — backend {BACKEND}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
