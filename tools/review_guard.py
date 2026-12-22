"""Install in the review repo at tools/review_guard.py. Read-only, no private information or secrets."""

import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path
from zipfile import ZipFile

PREFIX = "sync/moesis-v"
RECEIPTS = "release-sync/"
LIMIT = 64 * 1024 * 1024


def check(value, msg):
    if not value:
        raise ValueError(msg)


def version(v):
    check(
        isinstance(v, str)
        and re.fullmatch(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}", v),
        "Malformed version",
    )
    return tuple(map(int, v.split(".")))


def git(*args):
    return subprocess.check_output(
        ["git", "--no-replace-objects", *args], timeout=40, stderr=subprocess.DEVNULL
    )


def show(ref, path):
    return git("cat-file", "blob", ref + ":" + path)


def download(v):
    url = (
        "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/slashand/vsextensions/moesis/"
        + v
        + "/vspackage"
    )
    with urllib.request.urlopen(url, timeout=30) as response:
        check(
            response.status == 200 and response.url.startswith("https://"),
            "Download failed",
        )
        raw = response.read(LIMIT + 1)
    check(len(raw) <= LIMIT, "Download too large")
    if raw[:2] == b"\x1f\x8b":
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as f:
            raw = f.read(LIMIT + 1)
    check(len(raw) <= LIMIT, "Package too large")
    return raw


def validate(pr, bot, get=download):
    base = pr["base"]["sha"]
    head = pr["head"]["sha"]
    branch = pr["head"]["ref"]
    check(all(re.fullmatch("[0-9a-f]{40}", key) for key in (base, head)), "Invalid ref")
    paths = set(
        git(
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--name-only",
            "-z",
            base + "..." + head,
            "--",
        )
        .decode()
        .split("\0")
    ) - {""}
    control = {p for p in paths if p.startswith(RECEIPTS)}
    if (
        not branch.startswith(PREFIX)
        and not control
        and (not bot or pr["user"]["login"] != bot)
    ):
        return "Ordinary PR"
    check(
        bot
        and pr["user"]["login"] == bot
        and pr["head"]["repo"]["id"] == pr["base"]["repo"]["id"] == 1503437321,
        "Unexpected PR author or repository",
    )
    check(
        branch.startswith(PREFIX) and pr["base"]["ref"] == "main" and not pr["draft"],
        "Only a ready release PR can pass",
    )
    v = branch[len(PREFIX) :]
    version(v)
    record = RECEIPTS + "v" + v + ".json"
    current = RECEIPTS + "current.json"
    check(control == {record, current}, "Missing or extra receipt files")
    check(
        git("merge-base", base, head).decode().strip() == base,
        "Wait for automatic refresh on the current main",
    )
    existing = set(
        git("ls-tree", "-r", "--name-only", "-z", base, "--", RECEIPTS)
        .decode()
        .split("\0")
    ) - {""}
    check(record not in existing, "This release already exists")
    if existing:
        check(
            current in existing
            and version(json.loads(show(base, current))["version"]) < version(v),
            "Older version blocked",
        )
    scope = json.loads(show(base, ".github/sync-scope.json"))
    check(paths - control <= set(scope["managed"]), "Outside approved client scope")
    for p in paths:
        info = git("ls-tree", head, "--", p)
        check(info.startswith(b"100644 blob "), "Unsafe Git mode or unapproved deletion")
        if p not in control:
            body = show(head,p)
            check(len(body) <= 512000 and b"\0" not in body and
                  not re.search(rb"-----BEGIN [A-Z ]*PRIVATE KEY|(?:gh[pousr]_|github_pat_|[rs]k_(?:live|test)_|whsec_|AKIA)[\w-]{12,}",body),
                  "Unexpected source content")
    raw = get(v)
    with ZipFile(io.BytesIO(raw)) as z:
        check(
            z.getinfo("extension/package.json").file_size < 4_000_000,
            "Manifest too large",
        )
        pkg = json.loads(z.read("extension/package.json"))
        check(
            [pkg[k] for k in ("publisher", "name", "version")]
            == ["slashand", "moesis", v],
            "Wrong extension or version",
        )
    expected = {
        "extension": "slashand.moesis",
        "version": v,
        "bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "scope": "reviewed-source-subset",
    }
    canonical = (json.dumps(expected, indent=2, sort_keys=True) + "\n").encode()
    check(show(head, record) == show(head, current) == canonical, "Receipt conflict")
    return "Published release verified " + v


if __name__ == "__main__":
    try:
        print(
            validate(
                json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())[
                    "pull_request"
                ],
                os.environ.get("SYNC_BOT"),
            )
        )
    except Exception:  # noqa: BLE001 - never echo untrusted content to Actions logs
        sys.exit(
            "Release gate failed. Drafts wait for automatic promotion. Check the private run for other failures."
        )
