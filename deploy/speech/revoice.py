#!/usr/bin/env python3
"""Re-render the narration clips of one stage that an older engine voiced.

A classroom keeps its narration as audio assets referenced by id from each
speech action, so a room whose run paused mid-narration ends up with clips from
two engines. This finds the clips in a stage that are not MP3 (the current
engine's format), reads back the line each one speaks from the stage's own
scenes, renders it again through the speech service, and repoints the asset at
the new bytes. Clip ids do not change, so nothing else in the room moves.

  python3 revoice.py --stage stage-xxxx [--apply]

Without --apply it prints what it would do. With it, the affected asset rows are
copied to backup tables first.
"""

import argparse
import hashlib
import json
import subprocess
import sys
import urllib.request

# The statement arrives on stdin: a clip's bytes as hex are far past the length
# an argument may carry.
PSQL = ["docker", "exec", "-i", "openmaic-postgres-1", "psql", "-U", "openmaic",
        "-d", "openmaic", "-At", "-v", "ON_ERROR_STOP=1", "-f", "-"]


def sql(statement):
    result = subprocess.run(PSQL, input=statement, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(result.stderr.strip() or "psql failed")
    return result.stdout


def speech_url():
    address = subprocess.run(
        ["docker", "inspect", "atheniq-speech", "--format",
         "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"],
        capture_output=True, text=True,
    ).stdout.strip()
    return f"http://{address}:5050/v1/audio/speech"


def render(url, text, voice="alloy"):
    body = json.dumps({"model": "tts-1", "input": text, "voice": voice}).encode()
    request = urllib.request.Request(url, data=body, headers={"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=180) as response:
        return response.read()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", required=True)
    parser.add_argument("--voice", default="alloy")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    stale = [
        line.split("|")
        for line in sql(
            "select id, content_hash from asset_entries "
            f"where mime <> 'audio/mpeg' and meta->>'stageId' = '{args.stage}'"
        ).splitlines()
        if line
    ]
    if not stale:
        print("nothing to re-render: every clip in this stage is already the current format")
        return

    scenes = sql(f"select data::text from document_scenes where stage_id = '{args.stage}'").splitlines()
    spoken = {}
    for line in scenes:
        if not line.strip():
            continue
        scene = json.loads(line)
        for action in scene.get("actions") or []:
            if action.get("type") == "speech" and action.get("audioId") and action.get("text"):
                spoken[action["audioId"]] = action["text"].strip()

    url = speech_url()
    rows = []
    for clip, old_hash in stale:
        text = spoken.get(clip)
        if not text:
            print(f"skip {clip}: no speech line names it")
            continue
        rows.append((clip, old_hash, text))
        print(f"{clip}: {len(text)} chars — {text[:70]}…")

    print(f"\n{len(rows)} of {len(stale)} stale clip(s) can be re-rendered")
    if not args.apply:
        print("dry run; pass --apply to write")
        return

    ids = ", ".join(f"'{clip}'" for clip, _, _ in rows)
    sql(
        "create table if not exists asset_entries_revoice_backup as "
        "select * from asset_entries where false"
    )
    sql(
        "create table if not exists asset_blobs_revoice_backup as "
        "select * from asset_blobs where false"
    )
    sql(f"insert into asset_entries_revoice_backup select * from asset_entries where id in ({ids})")
    hashes = ", ".join(f"'{old}'" for _, old, _ in rows)
    sql(f"insert into asset_blobs_revoice_backup select * from asset_blobs where content_hash in ({hashes})")
    print(f"backed up {len(rows)} entry row(s) and their blobs")

    for clip, _, text in rows:
        audio = render(url, text, args.voice)
        digest = "sha256-" + hashlib.sha256(audio).hexdigest()
        sql(
            "insert into asset_blobs (content_hash, bytes, byte_size, unreferenced_at) "
            f"values ('{digest}', decode('{audio.hex()}', 'hex'), {len(audio)}, null) "
            "on conflict (content_hash) do nothing"
        )
        sql(
            "update asset_entries set "
            f"content_hash = '{digest}', mime = 'audio/mpeg', "
            "meta = jsonb_set(meta, '{contentType}', '\"audio/mpeg\"'), "
            f"revision = revision + 1 where id = '{clip}'"
        )
        print(f"{clip} -> {digest[:19]}… {len(audio)} bytes of mp3")

    print("\nnow:", sql(
        "select mime, count(*) from asset_entries "
        f"where meta->>'stageId' = '{args.stage}' group by mime"
    ).strip().replace("\n", " / "))


if __name__ == "__main__":
    sys.exit(main())
