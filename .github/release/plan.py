#!/usr/bin/env python3
"""
Release to production, step 1 (no approval needed): what would go live.
For each app: the commit staging runs now, whether it passed staging, every pull request since the last production
release, the database changes (migrations) it brings, and warnings. Writes it to the run page, where the Approve
button is, and to release-plan.json for step 2.
"""
import base64, json, os, re, sys
from common import APPS, OWNER, all_versions, gh, output, release_tags, semver, summary

parts = os.environ.get("PARTS", "all")
wanted = {"all": {"api", "web", "ayn"}, "api": {"api"}, "web": {"web"}, "ayn": {"ayn"}, "api+web": {"api", "web"}}[parts]

highest = None
plan = {"apps": [], "problems": []}
for app in APPS:
    repo = app["repo"]
    head = gh("GET", f"/repos/{OWNER}/{repo}/branches/{app['branch']}")["commit"]
    sha = head["sha"]
    tags = release_tags(repo)
    last = tags[0] if tags else None
    for name in all_versions(repo):
        if highest is None or semver(name) > semver(highest): highest = name
    entry = {"key": app["key"], "repo": repo, "name": app["name"], "sha": sha, "short": sha[:7], "branch": app["branch"],
             "last": last["name"] if last else None, "lastSha": last["commit"]["sha"] if last else None, "include": app["key"] in wanted,
             "prs": [], "migrations": [], "warnings": [], "files": 0, "commits": 0}
    if not entry["include"]:
        plan["apps"].append(entry); continue

    # 1. It must have gone live on staging and passed there.
    runs = gh("GET", f"/repos/{OWNER}/{repo}/actions/workflows/{app['workflow']}/runs?head_sha={sha}&per_page=20")["workflow_runs"]
    staged = [r for r in runs if r["event"] in ("push", "workflow_dispatch") and r["conclusion"] == "success"]
    if not staged:
        # The run can be red because a check after the deploy found issues (POSMAIN's sanity run): the deploy itself
        # still counts. Its findings are shown as a warning. Also when the run ended "cancelled" after the deploy
        # finished (a newer sanity run cancels an older one): what counts is that the deploy job succeeded.
        for r in runs:
            if r["event"] not in ("push", "workflow_dispatch") or r["conclusion"] is None: continue
            jobs = gh("GET", f"/repos/{OWNER}/{repo}/actions/runs/{r['id']}/jobs")["jobs"]
            dep = [j for j in jobs if j["name"].lower().startswith("deploy")]
            if dep and all(j["conclusion"] == "success" for j in dep):
                staged = [r]
                bad = [j["name"] for j in jobs if j["conclusion"] not in ("success", "skipped")]
                if bad:
                    entry["warnings"].append(f"Deployed to staging, but {', '.join(bad)} did not pass: read [that run]({r['html_url']}) before approving.")
                break
    entry["staging"] = staged[0]["html_url"] if staged else None
    if not staged:
        failed = [r for r in runs if r["conclusion"] not in (None, "success")]
        why = f"its staging deploy {failed[0]['conclusion']}" if failed else "it has not been deployed to staging yet"
        plan["problems"].append(f"{app['name']}: commit {sha[:7]} on {app['branch']} — {why}. Merge or fix it on staging first.")

    # 2. What changed since the last production release.
    if entry["lastSha"] == sha:
        entry["warnings"].append(f"No change since {entry['last']}: it will not be deployed again.")
        entry["include"] = False
    else:
        base = entry["lastSha"]
        if base:
            cmp = gh("GET", f"/repos/{OWNER}/{repo}/compare/{base}...{sha}")
            commits, files = cmp["commits"], cmp.get("files", [])
            if cmp.get("status") == "diverged":
                entry["warnings"].append(f"{entry['last']} is not an ancestor of {app['branch']}: check the branches.")
        else:
            commits = gh("GET", f"/repos/{OWNER}/{repo}/commits?sha={sha}&per_page=100")
            files = []
        entry["commits"] = len(commits); entry["files"] = len(files)
        numbers = []
        for c in commits:
            m = re.match(r"Merge pull request #(\d+)", c["commit"]["message"])
            if m: numbers.append(int(m.group(1)))
        for n in dict.fromkeys(numbers):
            pr = gh("GET", f"/repos/{OWNER}/{repo}/pulls/{n}")
            entry["prs"].append({"number": n, "title": pr["title"], "url": pr["html_url"], "by": pr["user"]["login"],
                                 "merged": (pr.get("merged_at") or "")[:10]})
        if not entry["prs"]:
            entry["prs"] = [{"number": None, "title": c["commit"]["message"].splitlines()[0], "url": c["html_url"], "by": (c.get("author") or {}).get("login", ""), "merged": c["commit"]["author"]["date"][:10]} for c in commits[-30:]]
        # 3. Database changes.
        for f in files:
            name = f["filename"]
            kind = "client databases" if "/Data/Migrations/" in name else "control database (Ayn)" if "/Data/ControlMigrations/" in name \
                else "SQL script" if name.startswith("db-migrations/") else None
            if not kind: continue
            if f["status"] == "added":
                text = gh("GET", f"/repos/{OWNER}/{repo}/contents/{name}?ref={sha}", raw=False)
                body = base64.b64decode(text["content"]).decode(errors="ignore")
                m = re.search(r'\[Migration\((\d+),\s*"([^"]+)"', body)
                entry["migrations"].append({"file": name.rsplit("/", 1)[-1], "where": kind, "what": m.group(2) if m else "", "number": int(m.group(1)) if m else None})
            elif f["status"] in ("modified", "removed", "renamed"):
                entry["warnings"].append(f"Migration {name} was {f['status']} after it was released — migrations must never change once applied. Stop and check.")
                plan["problems"].append(f"{app['name']}: an applied migration was {f['status']} ({name}).")
    plan["apps"].append(entry)

version = os.environ.get("VERSION", "").strip()
if not version:
    major, minor, patch = semver(highest) if highest else (1, -1, 0)
    version = f"v{major}.{minor + 1}.0" if highest else "v1.0.0"
if not semver(version):
    plan["problems"].append(f"'{version}' is not a version like v1.4.0.")
elif highest and semver(version) <= semver(highest):
    plan["problems"].append(f"{version} is not newer than the last release {highest}.")
for a in plan["apps"]:
    if a["include"]:
        exists = gh("GET", f"/repos/{OWNER}/{a['repo']}/git/ref/tags/{version}", ok=(404,))
        if exists: plan["problems"].append(f"{a['repo']} already has a tag {version}.")
plan["version"] = version
going = [a for a in plan["apps"] if a["include"]]
if not going: plan["problems"].append("Nothing to release: every chosen app is the same as in production.")
# Every check (sanity, reported issues from field tests, devices) must have passed on staging before production.
# A run still going or cancelled is not a pass either: wait for it (or re-run it) and plan again.
if os.environ.get("SANITY_RESULT") == "failure":
    plan["problems"].append(f"The latest staging sanity run failed ({os.environ.get('SANITY_URL', '')}): fix what it found, let staging redeploy, then release.")
elif os.environ.get("SANITY_RESULT") not in (None, "", "success"):
    plan["problems"].append(f"The latest staging sanity run has not passed yet ({os.environ.get('SANITY_RESULT') or 'running'}): wait for it to finish green, then release.")

# ------------------------------------------------------------------ the page you approve from
L = [f"# Release {version} to production", ""]
if plan["problems"]:
    L += ["## ⛔ Cannot release", ""] + [f"- {p}" for p in plan["problems"]] + ["", "Do not approve: the next step will stop.", ""]
else:
    L += [f"**Approve below to put this live.** Order: API (backup → database changes → switch → health check, rolls back by itself) → POSMAIN → Ayn.", ""]
L += ["| App | Now in production | Goes live | Staging | Changes |", "|---|---|---|---|---|"]
for a in plan["apps"]:
    st = f"[passed]({a['staging']})" if a.get("staging") else ("—" if not a["include"] else "**not on staging**")
    L.append(f"| {a['name']} | {a['last'] or 'nothing yet'} | {('`' + a['short'] + '`') if a['include'] else 'unchanged'} | {st} | "
             f"{len(a['prs'])} PRs, {a['commits']} commits, {a['files']} files |" if a["include"] else f"| {a['name']} | {a['last'] or 'nothing yet'} | unchanged | — | — |")
for a in going:
    L += ["", f"## {a['name']} — {a['repo']} `{a['short']}`", ""]
    L += [f"- [#{p['number']}]({p['url']}) {p['title']} · {p['by']} · {p['merged']}" if p["number"] else f"- [{p['title']}]({p['url']}) · {p['merged']}" for p in a["prs"]]
    if a["migrations"]:
        L += ["", "**Database changes** (applied by the deploy after a backup; additive, safe to run twice):", ""]
        L += [f"- `{m['file']}` → {m['where']}: {m['what']}" for m in a["migrations"]]
    elif a["key"] == "api":
        L += ["", "No database changes."]
    for w in a["warnings"]: L += ["", f"> ⚠ {w}"]
if os.environ.get("SANITY_URL"):
    L += ["", f"Latest staging sanity run: [{os.environ.get('SANITY_RESULT', 'see run')}]({os.environ['SANITY_URL']})"]
summary("\n".join(L))
json.dump(plan, open("release-plan.json", "w"), indent=2)
open("release-notes.md", "w").write("\n".join(L))
output("version", version)
output("ok", "false" if plan["problems"] else "true")
