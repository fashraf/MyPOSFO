#!/usr/bin/env python3
"""
Release to production, step 2 (runs only after your Approve click): for each app in the plan, in order — tag the exact
commit that passed staging, start its production deploy, wait for it to finish, and stop at the first failure (the
deploy itself has already rolled that app back by then). Then GitHub releases with the notes, and a health check of
the production addresses.
"""
import json, os, sys, time, urllib.request
from datetime import datetime, timezone
from common import APPS, OWNER, gh, summary

plan = json.load(open("release-plan.json"))
version = plan["version"]
notes = open("release-notes.md").read()
by = os.environ.get("APPROVER", "")
run_url = os.environ.get("RUN_URL", "")
apps = {a["key"]: a for a in APPS}

def wait(repo, workflow, sha, since, label, event):
    """Finds the deploy run for this tag and waits for it."""
    run = None
    for _ in range(60):
        runs = gh("GET", f"/repos/{OWNER}/{repo}/actions/workflows/{workflow}/runs?head_sha={sha}&event={event}&per_page=10")["workflow_runs"]
        runs = [r for r in runs if r["created_at"] >= since]
        if runs: run = runs[0]; break
        time.sleep(10)
    if not run: return False, f"{label}: the production deploy did not start (is MYPOS_BOT_TOKEN allowed on {repo}?)."
    summary(f"- {label}: deploying — [run]({run['html_url']})")
    told = False
    deadline = time.time() + 90 * 60
    while time.time() < deadline:
        r = gh("GET", f"/repos/{OWNER}/{repo}/actions/runs/{run['id']}")
        if r["status"] == "completed":
            return r["conclusion"] == "success", f"{label}: {r['conclusion']} — {r['html_url']}"
        if r["status"] == "waiting" and not told:
            summary(f"  - ⏸ {repo}'s *production* environment is asking for a second approval. Approve it there, or remove its reviewers (guide, step D).")
            told = True
        time.sleep(15)
    return False, f"{label}: still running after 90 minutes — {run['html_url']}"

done, failed = [], None
summary(f"# Releasing {version}" + (f" (approved by {by})" if by else ""))
for entry in plan["apps"]:
    if not entry["include"]: continue
    app = apps[entry["key"]]
    repo, sha = entry["repo"], entry["sha"]
    since = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    existing = gh("GET", f"/repos/{OWNER}/{repo}/git/ref/tags/{version}", ok=(404,))
    if existing and existing["object"]["sha"] != sha:
        summary(f"- ❌ {entry['name']}: {repo} already has {version} on another commit. Run the release with a new version.")
        failed = entry["name"]; break
    if not existing:
        gh("POST", f"/repos/{OWNER}/{repo}/git/refs", {"ref": f"refs/tags/{version}", "sha": sha})
    summary(f"- {entry['name']}: tagged {version} on `{entry['short']}`")
    if app["tag_deploys"]:
        ok, text = wait(repo, app["workflow"], sha, since, entry["name"], "push")
    else:
        gh("POST", f"/repos/{OWNER}/{repo}/actions/workflows/{app['workflow']}/dispatches", {"ref": version, "inputs": {"environment": "production"}})
        ok, text = wait(repo, app["workflow"], sha, since, entry["name"], "workflow_dispatch")
    summary(f"  - {'✅' if ok else '❌'} {text}")
    section = notes.split(f"## {entry['name']}")[1].split("\n## ")[0] if f"## {entry['name']}" in notes else ""
    body = f"Production release {version}{' approved by ' + by if by else ''}. [Release run]({run_url})\n\n## {entry['name']}{section}"
    gh("POST", f"/repos/{OWNER}/{repo}/releases", {"tag_name": version, "name": f"{version} · {entry['name']}", "body": body[:120000],
                                                    "draft": False, "prerelease": not ok, "make_latest": "true" if ok else "false"})
    if not ok:
        failed = entry["name"]; break
    done.append(entry["name"])

# Health of the production addresses (repository variables POS_URL_PRODUCTION, ADMIN_URL_PRODUCTION, API_URL_PRODUCTION).
checks = []
for var, path in (("POS_URL_PRODUCTION", "/health"), ("API_URL_PRODUCTION", "/health"), ("ADMIN_URL_PRODUCTION", "/")):
    base = os.environ.get(var, "").rstrip("/")
    if not base: continue
    try:
        with urllib.request.urlopen(base + path, timeout=20) as r:
            checks.append(f"- {'✅' if r.status == 200 else '❌'} {base}{path} → {r.status}")
    except Exception as e:
        checks.append(f"- ❌ {base}{path} → {e}")
if checks: summary("\n## Production addresses\n" + "\n".join(checks))

if failed:
    summary(f"\n## ❌ Stopped at {failed}\nIt rolled itself back to the previous version. Already live: {', '.join(done) or 'nothing'}. "
            "Fix it on staging, then run this release again with a new version.")
    sys.exit(1)
summary(f"\n## ✅ {version} is live: {', '.join(done)}")
