#!/usr/bin/env python3
"""Publish the registrar's catalog into the Open edX LMS.

The registrar (`apps/institution`) owns the course catalog: a registrar adds a
section, corrects a title or retires an offering there. Open edX has no REST
endpoint that creates a course, so the two catalogs drift unless something
writes the difference into the LMS. This is that writer.

Every run:

  1. read the registrar's catalog from its admin API (`GET /api/admin/courses`);
  2. read what the LMS serves (`GET /api/courses/v1/courses/`, no token);
  3. create each published catalog course the LMS does not hold, through the
     CMS management command, keyed `course-v1:<org>+<code>+<term>`;
  4. correct the display name of a course whose title changed in the registrar.

It is idempotent and safe to run on a timer: a course already present under the
same number and run is never re-created, and a failure on one course does not
stop the rest. Only `published` courses are pushed — a draft is a registrar's
working record, not something students should find in the catalog.

Configuration is the environment (see `lms-publish.env`):

  ATHENIQ_REGISTRAR_URL   default https://registrar.atheniq.institute
  ATHENIQ_ADMIN_TOKEN     bearer token for /api/admin/* (required)
  ATHENIQ_LMS_URL         default https://atheniq.courses
  ATHENIQ_LMS_ORG         default AthenIQ
  ATHENIQ_LMS_CONTAINER   default tutor_local-cms-1
"""

from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request

REGISTRAR_URL = os.environ.get("ATHENIQ_REGISTRAR_URL", "https://registrar.atheniq.institute").rstrip("/")
LMS_URL = os.environ.get("ATHENIQ_LMS_URL", "https://atheniq.courses").rstrip("/")
ORG = os.environ.get("ATHENIQ_LMS_ORG", "AthenIQ")
# `create_course` records the staff user it acts as, by email or numeric id.
USER = os.environ.get("ATHENIQ_LMS_USER", "")
CONTAINER = os.environ.get("ATHENIQ_LMS_CONTAINER", "tutor_local-cms-1")
TOKEN = os.environ.get("ATHENIQ_ADMIN_TOKEN", "").strip()

PAGE = 100


def log(message: str) -> None:
    print(message, flush=True)


def get_json(url: str, token: str | None = None) -> dict:
    request = urllib.request.Request(url, headers={"accept": "application/json"})
    if token:
        request.add_header("authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def catalog() -> list[dict]:
    if not TOKEN:
        raise SystemExit("ATHENIQ_ADMIN_TOKEN is not set; cannot read the registrar catalog")
    if not USER:
        raise SystemExit("ATHENIQ_LMS_USER is not set; create_course needs a staff user to act as")
    body = get_json(f"{REGISTRAR_URL}/api/admin/courses", TOKEN)
    courses = body.get("courses")
    if not isinstance(courses, list):
        raise SystemExit(f"registrar answered without a courses list: {str(body)[:200]}")
    return courses


def lms_courses() -> dict[tuple[str, str], str]:
    """Map (number, run) -> current display name for everything the LMS serves."""
    found: dict[tuple[str, str], str] = {}
    page = 1
    while True:
        body = get_json(f"{LMS_URL}/api/courses/v1/courses/?page_size={PAGE}&page={page}")
        results = body.get("results") or []
        for item in results:
            course_id = str(item.get("id") or "")
            # course-v1:Org+Number+Run
            parts = course_id.split(":", 1)
            if len(parts) != 2:
                continue
            segments = parts[1].split("+")
            if len(segments) != 3:
                continue
            _, number, run = segments
            found[(number.strip().upper(), run.strip())] = str(item.get("name") or "")
        if not body.get("pagination", {}).get("next") and len(results) < PAGE:
            break
        page += 1
        if page > 50:
            break
    return found


def manage(*args: str, timeout: int = 180) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["docker", "exec", CONTAINER, "./manage.py", "cms", *args],
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def create(course: dict) -> bool:
    code = str(course["code"]).upper()
    term = str(course["termId"])
    title = f"{code} — {str(course.get('title') or code).strip()}"
    # create_course <modulestore> <user> <org> <number> <run> [name] [start]
    result = manage("create_course", "split", USER, ORG, code, term, title)
    if result.returncode != 0:
        log(f"FAIL create {ORG}/{code}/{term}: {(result.stderr or result.stdout).strip().splitlines()[-1][:300]}")
        return False
    log(f"created course-v1:{ORG}+{code}+{term} ({title})")
    return True


def rename(course_id: str, title: str) -> bool:
    program = f"""
from opaque_keys.edx.keys import CourseKey
from xmodule.modulestore.django import modulestore
from django.contrib.auth import get_user_model

key = CourseKey.from_string({course_id!r})
store = modulestore()
course = store.get_course(key)
if course is None:
    raise SystemExit("course not found in the modulestore")
course.display_name = {title!r}
uid = get_user_model().objects.filter(is_superuser=True).values_list("id", flat=True).first()
if uid is None:
    raise SystemExit("no superuser to attribute the edit to")
store.update_item(course, uid)
"""
    encoded = base64.b64encode(program.encode()).decode()
    result = manage("shell", "-c", f"import base64;exec(base64.b64decode({encoded!r}))")
    if result.returncode != 0:
        log(f"FAIL rename {course_id}: {(result.stderr or result.stdout).strip().splitlines()[-1][:300]}")
        return False
    log(f"renamed {course_id} to {title!r}")
    return True


def main() -> int:
    courses = catalog()
    served = lms_courses()
    failures = 0
    created = 0
    renamed = 0

    for course in courses:
        if str(course.get("status") or "") != "published":
            continue
        code = str(course.get("code") or "").upper()
        term = str(course.get("termId") or "")
        if not code or not term:
            log(f"skip a catalog record without a code or term: {str(course)[:120]}")
            continue
        title = f"{code} — {str(course.get('title') or code).strip()}"
        course_id = f"course-v1:{ORG}+{code}+{term}"
        current = served.get((code, term))
        if current is None:
            failures += 0 if create(course) else 1
            created += 1
            continue
        if current.strip() != title.strip():
            failures += 0 if rename(course_id, title) else 1
            renamed += 1

    log(
        f"summary: {len(courses)} catalog courses, {len(served)} served by the LMS, "
        f"{created} created, {renamed} renamed, {failures} failure(s)"
    )
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
