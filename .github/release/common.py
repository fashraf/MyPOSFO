"""Shared helpers for the release workflow: GitHub REST calls with the bot token, versions, the three apps."""
import json, os, re, time, urllib.error, urllib.request

OWNER = os.environ.get("OWNER", "fashraf")
TOKEN = os.environ.get("GH_TOKEN", "")
# The three parts, in the order they go live: the API first (it migrates the databases and stays compatible with the
# previous web apps), then POSMAIN, then Ayn.
APPS = [
    {"key": "api", "repo": "MyPosAPI", "name": "API + databases", "branch": "develop", "workflow": "deploy.yml", "tag_deploys": True},
    {"key": "web", "repo": "MyPOSFO", "name": "POSMAIN (pos)", "branch": "develop", "workflow": "deploy.yml", "tag_deploys": True},
    {"key": "ayn", "repo": "MyPosSA", "name": "Ayn (admin)", "branch": "main", "workflow": "deploy.yml", "tag_deploys": False},
]

def gh(method, path, body=None, raw=False, ok=(200, 201, 204)):
    url = path if path.startswith("http") else f"https://api.github.com{path}"
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(), headers={
        "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        **({"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}), **({"Content-Type": "application/json"} if body is not None else {})})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
                return data.decode() if raw else (json.loads(data) if data else None)
        except urllib.error.HTTPError as e:
            if e.code in ok: return None
            if e.code in (502, 503, 504) and attempt < 3: time.sleep(3 * (attempt + 1)); continue
            raise RuntimeError(f"GitHub {method} {path}: {e.code} {e.read().decode(errors='ignore')[:300]}")

def semver(tag):
    m = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", tag or "")
    return tuple(int(x) for x in m.groups()) if m else None

def release_tags(repo):
    tags = []
    page = 1
    while True:
        batch = gh("GET", f"/repos/{OWNER}/{repo}/tags?per_page=100&page={page}") or []
        tags += [t for t in batch if semver(t["name"])]
        if len(batch) < 100: break
        page += 1
    return sorted(tags, key=lambda t: semver(t["name"]), reverse=True)

def summary(text):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as f: f.write(text + "\n")
    print(text)

def output(name, value):
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f: f.write(f"{name}={value}\n")
