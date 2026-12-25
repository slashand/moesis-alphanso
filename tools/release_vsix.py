"""Mirror only an approved source release. Never build or execute the downloaded extension."""

import hashlib
import json
import os
from pathlib import Path

from review_guard import PREFIX, check, download, git, validate, version

BOT = "slashand-moesis-release-sync[bot]"


def prepare(pr, destination, get=download):
    """Recheck the merged tree against its first parent, then write the exact verified bytes."""
    check(pr["merged"] is True and pr["user"]["login"] == BOT, "Not a merged review")
    merged = git("rev-parse", "HEAD").decode().strip()
    check(merged == pr["merge_commit_sha"], "Wrong release commit")
    branch = pr["head"]["ref"]
    check(branch.startswith(PREFIX), "Unexpected release branch")
    number = branch[len(PREFIX):]
    version(number)
    check(not git("tag", "--list", "v" + number).strip(), "Release tag already exists")
    parent = git("rev-parse", "HEAD^1").decode().strip()
    review = {**pr, "base": {**pr["base"], "sha": parent}, "head": {**pr["head"], "sha": merged}}
    raw = get(number)
    check(validate(review, BOT, lambda _: raw) == "Published release verified " + number,
          "Release did not pass the source guard")
    package = destination / f"moesis-{number}.vsix"
    with package.open("xb") as output:
        output.write(raw)
    with (destination / (package.name + ".sha256")).open("x", encoding="ascii", newline="\n") as output:
        output.write(f"{hashlib.sha256(raw).hexdigest()}  {package.name}\n")
    return number


if __name__ == "__main__":
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
    result = prepare(event["pull_request"], Path(os.environ["RUNNER_TEMP"]))
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        output.write(f"version={result}\n")
