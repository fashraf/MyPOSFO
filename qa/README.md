# Sanity QA

Runs after every staging deploy (and on demand: Actions → **Sanity QA** → Run workflow). It checks the database, the API and the front end on desktop and on a 360×720 handheld, then:

1. writes `MyPOS_Staging_Sanity_Report_<date>.pdf` (same layout as the manual issue reports: counts, one issue per page with a screenshot, then every check run),
2. opens one GitHub issue per problem (`[WEB-MAJ-04] Charge button is covered…`), comments if it is still failing, and **closes it automatically** once a later run passes.

Run locally against any address:

```
pip install -r qa/requirements.txt && python -m playwright install chromium
python qa/run_sanity.py --base http://localhost:5173 --out qa-out --only frontend
```

Add a check: give it a new fixed ID in `checks/<area>.py` (never reuse an ID), a severity, the problem title, and what it verifies.

## Reported issues (testers' reports)

Every problem in a tester's report gets a fixed ID in `checks/reported.py` (`REP-MAJ-01`, `REP-MOD-03`…), with the report it came from. Each one is checked on every run, so a fixed issue cannot quietly come back, and its GitHub issue opens or closes by itself like any other check.

- **staging**: checked on the deployed site without signing in (what a device sees when it opens the till).
- **build**: checked on a demo build of the same commit, started inside the QA job. Sign-in works there, so screen checks (Invoices filter, receipt, QR, keyboard, code screen) always run.
- **device**: needs the real device (paper, the SUNMI itself). The result comes from `qa/device_results.json`: after a retest, set `pass` or `fail` with the date, build and a note (`retest` = the fix shipped, waiting for the device).

New report: add one `issue(...)` per problem with the next ID, the source (report name, date, its own defect number) and its check, or `kind="device"`. The run lists every reported issue in the PDF with where it came from.

Run only these: `python qa/run_sanity.py --only reported --base <site> --build-base http://localhost:5173`.
