# A voice server with no quota behind it: Piper runs the model on this CPU.
# It answers the one OpenAI-shaped call OpenMAIC's openai-tts provider makes.
FROM debian:bookworm-slim

ARG PIPER_RELEASE=v1.2.0
ARG VOICE=en_US-lessac-medium

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl python3 tar \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/piper.tar.gz \
      "https://github.com/rhasspy/piper/releases/download/${PIPER_RELEASE}/piper_amd64.tar.gz" \
    && tar -xzf /tmp/piper.tar.gz -C /opt \
    && rm /tmp/piper.tar.gz

RUN mkdir -p /voices \
    && curl -fsSL -o "/voices/${VOICE}.onnx" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/${VOICE}.onnx" \
    && curl -fsSL -o "/voices/${VOICE}.onnx.json" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/${VOICE}.onnx.json"

ENV PIPER_MODEL=/voices/en_US-lessac-medium.onnx
ENV PORT=5050

COPY server.py /opt/server.py
EXPOSE 5050
CMD ["python3", "/opt/server.py"]
