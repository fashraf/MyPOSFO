"""Security, screen-size and app check-ups against one environment, with the same report, PDF and GitHub issues as the
sanity run.

  python qa/run_checks.py --suite security   --pos https://dashboard.nazad.sa --api https://api.nazad.sa --ayn https://ayn.nazad.sa
  python qa/run_checks.py --suite resolution --pos https://pos.wateeq.com
  python qa/run_checks.py --suite app        --apk NazadPOS-*.apk --expect-url https://dashboard.nazad.sa
  python qa/run_checks.py --suite all …

Exit code 1 when a Major issue is found that is not waiting on an owner action."""
from __future__ import annotations

import argparse, glob, json, os, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from checks.common import SUITE_VERSION  # noqa: E402
import report  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--suite", choices=["security", "resolution", "app", "all"], required=True)
    ap.add_argument("--env", default=(os.environ.get("QA_ENV") or "production"))
    ap.add_argument("--pos", default=os.environ.get("QA_POS_URL"))
    ap.add_argument("--api", default=os.environ.get("QA_API_URL"))
    ap.add_argument("--ayn", default=os.environ.get("QA_AYN_URL"))
    ap.add_argument("--server-ip", default=os.environ.get("QA_SERVER_IP"))
    ap.add_argument("--apk", action="append", default=[])
    ap.add_argument("--expect-url", default=os.environ.get("QA_APP_URL"))
    ap.add_argument("--other-url", action="append", default=[])
    ap.add_argument("--out", default="qa-out")
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    suites = ["security", "resolution", "app"] if a.suite == "all" else [a.suite]

    results = []
    if "security" in suites and a.pos:
        from checks import security
        print("· security checks (read-only)"); results += security.run(a.pos, a.api or a.pos, a.ayn, a.server_ip)
    if "resolution" in suites and a.pos:
        from checks import resolution
        print("· screen sizes (phones, tablets, desktop; English and Arabic)"); results += resolution.run(a.pos, out)
    if "app" in suites:
        from checks import app
        apks = [Path(p) for pat in a.apk for p in glob.glob(pat)]
        print(f"· app check-up ({len(apks)} APK)"); results += app.run(apks, a.expect_url or "", a.other_url, os.environ.get("ANDROID_CERT_SHA256") or None)

    riyadh = datetime.now(timezone.utc) + timedelta(hours=3)
    kind = {"security": "Security", "resolution": "Screen size", "app": "App check-up", "all": "Security and check-up"}[a.suite]
    meta = {
        "title": f"MyPOS {a.env.capitalize()} {kind} Report",
        "subtitle": f"Suite v{SUITE_VERSION} · {a.env} · {os.environ.get('QA_TRIGGER', 'manual run')} · {riyadh:%d %B %Y %H:%M} (Riyadh)",
        "file": f"MyPOS_{a.env.capitalize()}_{kind.replace(' ', '_')}_Report_{riyadh:%Y-%m-%d_%H%M}.pdf",
        "suite_version": SUITE_VERSION, "web_version": "", "api_version": "",
    }
    (out / "findings.json").write_text(json.dumps({"meta": meta, "base": a.pos, "results": [r.to_json() for r in results]}, indent=2), encoding="utf-8")
    pdf = report.write(results, meta, out)

    fails = [r for r in results if r.status == "fail"]
    waiting = [r for r in fails if r.extra.get("owner_action")]
    sev = {s: sum(1 for r in fails if r.check.severity == s) for s in ("Major", "Moderate", "Minor")}
    lines = [f"## {meta['title']}", meta["subtitle"], "",
             f"**Major {sev['Major']} · Moderate {sev['Moderate']} · Minor {sev['Minor']}** · passed {sum(r.status == 'pass' for r in results)}/{len(results)}", ""]
    lines += [f"- **{r.check.id}** ({r.check.severity}) {r.check.title} — {r.detail}"
              + (f"  \n  ⏳ _Waiting on you:_ {r.extra['owner_action']}" if r.extra.get("owner_action") else f"  \n  _Where to fix:_ {r.check.fix}")
              for r in fails] or ["No issues found."]
    skipped = [r for r in results if r.status == "skip"]
    if skipped:
        lines += ["", f"Not run ({len(skipped)}):"] + [f"- {r.check.id} {r.check.title} — {r.detail}" for r in skipped]
    lines += ["", f"Report: `{pdf.name}` (download from this run's artifacts)."]
    (out / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    blocking = [r for r in fails if r.check.severity == "Major" and r not in waiting]
    sys.exit(1 if blocking else 0)


if __name__ == "__main__":
    main()
