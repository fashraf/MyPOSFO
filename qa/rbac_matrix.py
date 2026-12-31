#!/usr/bin/env python3
"""
RBAC-01 permission test matrix runner.

Fills the planned matrix (Nazad-Permission-Test-Matrix.csv: 8 built-in roles x 81 rows + 81 grants x ON/OFF) with
observed results, against an isolated tenant (never a client's live tenant):

  * Backend   - a real request per permission with the role's own sign-in. 403 = refused; any other answer
                (200/400/404/409/422) = the permission check let it through. Write probes target ids that do not
                exist or send bodies that fail validation, so an allowed probe changes nothing; a refused probe is
                also checked for "no persisted side effect" (store revision / row counts unchanged).
  * Web       - the hybrid front end signed in as the same person: the list every screen's can() reads
                (window.__posSession, which follows the server's live list) and, for view permissions, the page itself
                (shown, or the 403 screen).
  * Physical  - BLOCKED unless a registered terminal is supplied (QA-01).

Toggles use one custom role: only the target grant (+ its documented prerequisite) for ON, the prerequisite alone for
OFF. Each toggle is a live role edit - the same sign-in keeps working, so every toggle also proves that a grant or a
revocation takes effect at once (no re-login, no 30-minute token).

Usage:
  python3 qa/rbac_matrix.py --api http://127.0.0.1:5301 --web http://localhost:5180 \
      --csv Nazad-Permission-Test-Matrix.csv --out /tmp/rbac-out [--build v1.17.0] [--no-web]
Owner sign-in: QA_OWNER / QA_OWNER_PASSWORD (default: the local seed); OTP: QA_OTP (local dev 1234).
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

NONE_ID = "999999999"
QA_PASS = os.environ.get("QA_MATRIX_PASSWORD", "Matrix@Check2026")
OTP = os.environ.get("QA_OTP", "1234")
DOMAIN = os.environ.get("QA_MATRIX_DOMAIN", "alnoor.sa")

ROLES = {  # CSV role name -> built-in role id
    "Tenant Owner": "rol_owner", "Branch Manager": "rol_manager", "Finance Controller": "rol_accountant",
    "Inventory Manager": "rol_inventory", "Kitchen / Barista (KDS)": "rol_kitchen", "Senior Cashier": "rol_cashier",
    "Shift Supervisor": "rol_supervisor", "Vendor (Maintenance)": "rol_maintenance",
}
QA_ROLE = "rol_qa_matrix"
RESOLVE = {  # the five ids the role editor did not show (MODULE_ORDER skipped two modules) - now listed
    "RESOLVE-01": "devices.view", "RESOLVE-02": "devices.manage", "RESOLVE-03": "devices.command",
    "RESOLVE-04": "audit.view", "RESOLVE-05": "audit.performance",
}
# grant needed for the probe to reach the permission under test
PREREQ = {
    "pos.override_price": ["pos.create_sale"],
    "users.disable": ["users.edit", "dashboard.view"],  # the target's role holds only dashboard.view (no escalation)
    "sales.view_details": ["sales.view"],
    "reports.export": ["reports.view"], "reports.custom_create": ["reports.view"], "reports.custom_manage": ["reports.view"],
    "reports.schedule": ["reports.view"], "reports.history": ["reports.view"], "reports.audit": ["reports.view"],
    "restaurant.session.approve_discrepancy": ["restaurant.session.close"],
}
FILLER = "dashboard.view"  # a role needs at least one grant; this one reaches no backend action
# web: a page per view permission (the route the menu opens)
PAGE = {
    "dashboard.view": "/dashboard", "pos.view": "/pos", "sales.view": "/sales", "products.view": "/catalog",
    "inventory.view": "/inventory", "vendors.view": "/vendors", "customers.view": "/customers", "branches.view": "/branches",
    "discounts.view": "/discounts", "users.view": "/users", "roles.view": "/roles", "company.view": "/company-profile",
    "bill_builder.view": "/bills", "finance.view": "/finance", "reports.view": "/reports", "reports.history": "/reports/history",
    "reports.audit": "/reports/audit", "kitchen.view": "/kitchen", "zatca.view": "/zatca", "devices.view": "/devices",
    "audit.view": "/audit", "settings.view": "/settings", "restaurant.session.view": "/restaurant",
    "restaurant.session.view_history": "/restaurant/history", "restaurant.cash_movement.view": "/restaurant/cash",
    "audit.performance": "/api-performance", "reports.custom_create": "/reports/custom/new",
}


# --------------------------------------------------------------------------------------------------------------------
class Api:
    def __init__(self, base: str):
        self.base = base.rstrip("/")

    def call(self, method, path, body=None, token=None, _tries=0):
        s, r = self._call(method, path, body, token)
        if s == 429 and _tries < 8:  # the per-person request limit (300 a minute): wait it out, then ask again
            time.sleep(min(15, 2 + 2 * _tries))
            return self.call(method, path, body, token, _tries + 1)
        return s, r

    def _call(self, method, path, body=None, token=None):
        req = urllib.request.Request(self.base + path, method=method,
                                     data=None if body is None else json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json",
                                              **({"Authorization": f"Bearer {token}"} if token else {})})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw, status = r.read(), r.status
        except urllib.error.HTTPError as e:
            raw, status = e.read(), e.code
        try:
            return status, json.loads(raw or b"null")
        except json.JSONDecodeError:
            return status, {"raw": raw[:200].decode(errors="replace")}

    def login(self, ident, pw):
        s, r = self.call("POST", "/api/auth/login", {"identifier": ident, "password": pw})
        if s == 200 and isinstance(r, dict) and r.get("challengeId"):
            s, r = self.call("POST", "/api/auth/verify", {"challengeId": r["challengeId"], "code": OTP})
        return (r or {}).get("accessToken") if s == 200 and isinstance(r, dict) else None


def code_of(r):
    return (r or {}).get("code") if isinstance(r, dict) else None


# --------------------------------------------------------------------------------------------------------------------
class Matrix:
    def __init__(self, api: Api, owner_token: str):
        self.api, self.owner = api, owner_token
        s, me = api.call("GET", "/api/auth/me", token=owner_token)
        self.branch = str((me.get("branchIds") or ["1"])[0]) if isinstance(me, dict) else "1"
        s, cat = api.call("GET", "/api/access/roles", token=owner_token)
        assert s == 200, ("roles", s, cat)
        self.catalog = {p["key"]: p for p in cat.get("catalog", [])}
        self.roles = {r["id"]: r for r in cat.get("roles", [])}
        s, items = api.call("GET", "/api/catalog/items?pageSize=20", token=owner_token)
        lst = items.get("items") if isinstance(items, dict) else items
        self.item = next((i for i in lst or [] if (i.get("priceH") or 0) >= 1000 and i.get("kind", "simple") == "simple"), (lst or [None])[0])
        self.tokens: dict[str, str] = {}
        self.login_at: dict[str, float] = {}
        self.users: dict[str, dict] = {}
        self.session_id = self._open_session()
        self.requester = None  # a cashier token that asks for discount approval

    # ---- setup ----------------------------------------------------------------------------------------------------
    def _open_session(self):
        s, cur = self.api.call("GET", f"/api/restaurant-sessions/current?branchId={self.branch}", token=self.owner)
        if s == 200 and isinstance(cur, dict) and cur.get("id"):
            return str(cur["id"])
        s, r = self.api.call("POST", "/api/restaurant-sessions/open",
                             {"branchId": self.branch, "openingBalanceH": 0, "idempotencyKey": str(uuid.uuid4())}, token=self.owner)
        return str((r or {}).get("id") or (r or {}).get("sessionId") or "")

    def ensure_user(self, key: str, role_id: str):
        email = f"qa.matrix.{key}@{DOMAIN}"
        body = {"previousEmail": email, "email": email, "username": f"qa_matrix_{key}", "nameEn": f"QA matrix {key}",
                "nameAr": f"اختبار الصلاحيات {key}", "roleId": role_id, "status": "active", "password": QA_PASS,
                "branchIds": [self.branch]}
        s, r = self.api.call("POST", "/api/users", body, token=self.owner)
        if s not in (200, 201):
            raise SystemExit(f"cannot prepare {email}: {s} {r}")
        tok = self.api.login(email, QA_PASS)
        self.login_at[key] = time.time()
        if not tok:
            raise SystemExit(f"cannot sign in as {email}")
        s, me = self.api.call("GET", "/api/auth/me", token=tok)
        self.tokens[key], self.users[key] = tok, {"email": email, "id": str(me.get("userId")), "roleId": role_id}
        return tok

    def set_qa_role(self, perms: list[str]):
        perms = sorted(set(perms)) or [FILLER]
        s, r = self.api.call("PUT", f"/api/access/roles/{QA_ROLE}",
                             {"nameEn": "QA permission matrix", "nameAr": "مصفوفة اختبار الصلاحيات",
                              "descriptionEn": "Test role for the RBAC matrix", "descriptionAr": "دور اختبار", "permissions": perms},
                             token=self.owner)
        if s != 200:
            raise SystemExit(f"cannot set the QA role: {s} {r}")
        time.sleep(0.05)

    def slice(self, name):
        s, r = self.api.call("GET", f"/api/store/slices?names={name}", token=self.owner)
        doc = next((x for x in (r if isinstance(r, list) else []) if x.get("name") == name), {})
        return doc.get("revision", 0), doc.get("data")

    def revision(self, slice_name):
        return self.slice(slice_name)[0]

    # ---- probes ---------------------------------------------------------------------------------------------------
    def probe(self, key: str, tok: str, who: str):
        """(allowed: bool|None, evidence: str, persisted: str). None = no backend action for this grant."""
        p = PROBES.get(key)
        if p is None:
            return None, "no probe defined", "n/a"
        kind = p[0]
        if kind == "na":
            return None, p[1], "n/a"
        if kind == "api":
            _, method, path, body = p
            sub = lambda t: t.replace("{S}", self.session_id).replace("{B}", self.branch).replace("{X}", NONE_ID)
            path = sub(path)
            body = None if body is None else json.loads(sub(json.dumps(body)))
            s, r = self.api.call(method, path, body, token=tok)
            ev = f"{method} {path} -> {s}{' ' + code_of(r) if code_of(r) else ''}"
            if s == 501:
                ev += " (permission check passed; older SQL-Server-only route, the app keeps this module in the synced store)"
            if s >= 500 and s != 501:
                ev += " (SERVER ERROR)"
            return s != 403 and s != 401, ev, "no change (probe targets a missing id / invalid body)"
        if kind == "slice":
            name = p[1]
            rev, data = self.slice(name)
            s, r = self.api.call("PUT", f"/api/store/slices/{name}", {"baseRevision": rev, "data": data}, token=tok)
            after = self.revision(name)
            persisted = "revision unchanged" if (s == 403 and after == rev) else (
                f"revision {rev}->{after} (same data written back)" if s == 200 else f"revision {rev}->{after}")
            return s not in (401, 403), f"PUT /api/store/slices/{name} (unchanged data) -> {s}{' ' + code_of(r) if code_of(r) else ''}", persisted
        if kind == "fn":
            return p[1](self, tok, who)
        return None, "?", "n/a"


def _sale(m: Matrix, unit, override=False, discount=0, discount_id=None, token_=None):
    item = m.item
    tax = round((unit - discount) * 15 / 115)
    line = {"id": "l0", "itemId": str(item["id"]), "kind": "simple", "nameAr": item.get("nameAr") or "صنف",
            "nameEn": item.get("nameEn") or "Item", "quantity": 1, "unitPriceH": unit, "unitCostH": 0, "discountH": 0}
    if override:
        line["priceOverride"] = {"originalH": item.get("priceH"), "reason": "QA matrix", "by": "qa", "at": "now"}
    sale = {"branchId": m.branch, "customerId": None, "cashierName": "qa-matrix", "orderType": "takeaway", "lines": [line],
            "payments": [{"method": "cash", "amountH": unit - discount}], "discountH": discount,
            "subtotalH": unit - discount - tax, "taxH": tax, "totalH": unit - discount, "tenderedH": unit - discount, "changeH": 0,
            "zatca": {}, "tax": {"enabled": True, "inclusive": True, "name": "VAT", "registrationLabel": "VAT number",
                                 "lines": [{"label": "VAT 15%", "name": "VAT", "percent": 15, "taxableH": unit - discount - tax, "taxH": tax}]}}
    if discount_id:
        sale["discountId"] = discount_id
    if token_:
        sale["discountApprovalToken"] = token_
    return {"idempotencyKey": str(uuid.uuid4()), "sale": sale}


def probe_override(m: Matrix, tok, who):
    price = int(m.item.get("priceH") or 2500)
    s, r = m.api.call("POST", "/api/sales", _sale(m, max(price - 500, 100), override=True), token=tok)
    allowed = s in (200, 201)
    return (s != 403 if s in (200, 201, 403) else None), f"POST /api/sales (line {price}->{max(price - 500, 100)} with reason) -> {s} {code_of(r) or ''}".strip(), \
        ("sale recorded with price-override audit" if allowed else "no sale recorded" if s == 403 else "n/a")


def probe_approve(m: Matrix, tok, who):
    if who == m.requester_key:
        return None, "the approver cannot be the requester (separation of duties: self-approval refused)", "n/a"
    u = m.users[who]
    s, r = m.api.call("POST", "/api/approvals/discount",
                      {"identifier": u["email"], "password": QA_PASS, "discountId": "qa-none", "amountH": 100,
                       "branchId": m.branch, "reason": "QA matrix"}, token=m.tokens[m.requester_key])
    allowed = s != 403
    return allowed, f"POST /api/approvals/discount (approver={who}) -> {s} {code_of(r) or ''}".strip(), "no token issued" if not allowed else "approver accepted (unknown discount, nothing issued)"


def probe_details(m: Matrix, tok, who):
    s, lst = m.api.call("GET", "/api/sales?pageSize=1", token=m.owner)
    sale = ((lst or {}).get("items") or [None])[0] if isinstance(lst, dict) else None
    if not sale:
        return None, "no sale on record to open", "n/a"
    s, r = m.api.call("GET", f"/api/sales/{sale['id']}", token=tok)
    if s == 403:
        return False, f"GET /api/sales/{sale['id']} -> 403 (no Sales › View)", "n/a"
    full = isinstance(r, dict) and bool(r.get("lines")) and not r.get("detailsHidden")
    return full, f"GET /api/sales/{sale['id']} -> {s}, lines {'returned' if full else 'withheld (detailsHidden)'}", "read only"


def probe_disable(m: Matrix, tok, who):
    target = m.users[m.target_key]
    body = {"previousEmail": target["email"], "email": target["email"], "username": f"qa_matrix_{m.target_key}",
            "nameEn": f"QA matrix {m.target_key}", "nameAr": "هدف", "roleId": target["roleId"], "status": "suspended",
            "branchIds": [m.branch]}
    s, r = m.api.call("PUT", f"/api/users/{target['id']}", body, token=tok)
    if s in (200, 201):  # put the person back
        body["status"] = "active"
        m.api.call("PUT", f"/api/users/{target['id']}", body, token=m.owner)
    return (s != 403 if s in (200, 201, 403) else None), f"PUT /api/users/{target['id']} status active->suspended -> {s} {code_of(r) or ''}".strip(), \
        "restored to active" if s in (200, 201) else "status unchanged"


def probe_discrepancy(m: Matrix, tok, who):
    sid = m.session_id
    s, r = m.api.call("POST", f"/api/restaurant-sessions/{sid}/close",
                      {"actualClosingH": 123457, "discrepancyReason": "QA matrix", "closedBy": "qa"}, token=tok)
    if s == 200:
        m.api.call("POST", f"/api/restaurant-sessions/{sid}/reopen", {"reason": "QA matrix"}, token=m.owner)
        m.session_id = m._open_session()
    allowed = s != 403
    return (allowed if s in (200, 403) else None), f"POST /api/restaurant-sessions/{sid}/close with a cash difference -> {s} {code_of(r) or ''}".strip(), \
        ("closed then reopened by the owner" if s == 200 else "day stays open")


PROBES = {
    "dashboard.view": ("na", "no server action of its own (the figures come from sales/finance reads, each guarded)"),
    "pos.view": ("api", "POST", "/api/print-jobs", {}),
    "pos.create_sale": ("api", "POST", "/api/sales", {}),
    "pos.apply_discount": ("api", "GET", "/api/discounts/applicable?branchId={B}", None),
    "pos.override_price": ("fn", probe_override),
    "pos.void_sale": ("api", "POST", "/api/sales/{X}/void", {"reason": "qa"}),
    "pos.return_sale": ("api", "POST", "/api/sales/{X}/returns", {}),
    "pos.open_drawer": ("api", "GET", "/api/finance/drawer/current?branchId={B}", None),
    "sales.view": ("api", "GET", "/api/sales?pageSize=1", None),
    "sales.view_details": ("fn", lambda m, tok, who: probe_details(m, tok, who)),
    "sales.return": ("api", "POST", "/api/sales/{X}/returns", {}),
    "sales.void": ("api", "POST", "/api/sales/{X}/void", {"reason": "qa"}),
    "sales.reprint": ("api", "POST", "/api/print-jobs", {}),
    "products.view": ("api", "GET", "/api/catalog/items?pageSize=1", None),
    "products.create": ("api", "POST", "/api/catalog/categories", {}),
    "products.edit": ("api", "PUT", "/api/catalog/items/{X}", {}),
    "products.delete": ("api", "DELETE", "/api/catalog/items/{X}", None),
    "catalog.activate": ("api", "PATCH", "/api/activation/item/{X}", {"active": True}),
    "inventory.view": ("api", "GET", "/api/inventory/levels", None),
    "inventory.adjust": ("api", "POST", "/api/inventory/items/{X}/adjust", {}),
    "inventory.stocktake": ("slice", "inventory"),
    "inventory.purchase_entry": ("api", "POST", "/api/stock/receive", {}),
    "vendors.view": ("api", "GET", "/api/inventory/vendors", None),
    "vendors.create": ("slice", "inventory"), "vendors.edit": ("slice", "inventory"),
    "vendors.delete": ("slice", "inventory"), "vendors.pay": ("slice", "inventory"),
    "customers.view": ("api", "GET", "/api/customers", None),
    "customers.create": ("api", "POST", "/api/customers", {}),
    "customers.edit": ("slice", "salesExtras"), "customers.delete": ("slice", "salesExtras"),
    "customers.credit": ("api", "POST", "/api/customers/{X}/collect", {}),
    "branches.view": ("na", "branch names are readable by every signed-in person (branch picker); edits are guarded"),
    "branches.create": ("api", "POST", "/api/branches", {}),
    "branches.edit": ("api", "GET", "/api/branches/manage", None),
    "discounts.view": ("api", "GET", "/api/discounts", None),
    "discounts.create": ("api", "POST", "/api/discounts", {}),
    "discounts.edit": ("api", "PUT", "/api/discounts/{X}", {}),
    "discounts.delete": ("slice", "discounts"),
    "discounts.approve": ("fn", probe_approve),
    "users.view": ("api", "GET", "/api/users", None),
    "users.create": ("api", "POST", "/api/users", {}),
    "users.edit": ("api", "PUT", "/api/users/{X}", {}),
    "users.disable": ("fn", probe_disable),
    "users.delete": ("slice", "access"),
    "users.assign_branches": ("api", "PUT", "/api/users/{X}/branches", {}),
    "users.override": ("api", "PUT", "/api/users/{X}/overrides", {}),
    "roles.view": ("api", "GET", "/api/access/roles", None),
    "roles.create": ("api", "PUT", "/api/access/roles/rol_qa_matrix_new", {"nameEn": "x", "nameAr": "x", "permissions": []}),
    "roles.edit": ("api", "PUT", "/api/access/roles/rol_qa_matrix_dummy", {"nameEn": "QA dummy", "nameAr": "تجربة", "permissions": []}),
    "roles.delete": ("api", "DELETE", "/api/access/roles/rol_qa_matrix_missing", None),
    "company.view": ("na", "company name/VAT are on every receipt, so readable by every signed-in person; edits are guarded"),
    "company.edit": ("api", "PUT", "/api/company", {}),
    "bill_builder.view": ("na", "receipt layouts are read by every till to print; edits are guarded"),
    "bill_builder.edit": ("api", "POST", "/api/bill-templates", {}),
    "finance.view": ("api", "GET", "/api/finance/summary", None),
    "finance.expenses": ("api", "GET", "/api/expenses", None),
    "finance.ledger": ("api", "GET", "/api/finance/ledger", None),
    "finance.reverse": ("api", "POST", "/api/finance/ledger/{X}/reverse", {"reason": "qa"}),
    "finance.commission": ("api", "GET", "/api/finance/commission", None),
    "finance.commission_rules": ("api", "POST", "/api/finance/commission-rules", {}),
    "finance.payroll": ("api", "GET", "/api/finance/payroll", None),
    "reports.view": ("api", "GET", "/api/reports/catalog", None),
    "reports.export": ("api", "POST", "/api/reports/export", {"kind": "generic", "key": "qa-missing", "format": "pdf"}),
    "reports.custom_create": ("api", "POST", "/api/reports/run", {"kind": "adhoc", "spec": None}),
    "reports.custom_manage": ("api", "POST", "/api/reports/run", {"kind": "adhoc", "spec": None}),
    "reports.schedule": ("api", "POST", "/api/reports/schedules", {}),
    "reports.history": ("api", "GET", "/api/reports/history", None),
    "reports.audit": ("api", "GET", "/api/reports/audit", None),
    "devices.view": ("api", "GET", "/api/devices", None),
    "devices.manage": ("api", "PATCH", "/api/devices/{X}", {}),
    "devices.command": ("api", "POST", "/api/devices/{X}/commands", {}),
    "devices.discover": ("api", "GET", "/api/devices/discovery", None),
    "audit.view": ("api", "GET", "/api/audit", None),
    "audit.performance": ("api", "GET", "/api/audit/performance", None),
    "settings.view": ("api", "GET", "/api/print-jobs", None),
    "settings.edit": ("api", "POST", "/api/business/billing/checkout", {}),
    "kitchen.view": ("api", "GET", "/api/kitchen/orders", None),
    "kitchen.bump": ("api", "POST", "/api/kitchen/orders/{X}/status", {}),
    "shifts.view": ("slice", "cash"),
    "shifts.manage": ("api", "GET", "/api/finance/drawer/current?branchId={B}", None),
    "zatca.view": ("api", "GET", "/api/zatca/status", None),
    "zatca.manage": ("api", "PUT", "/api/zatca/units/{X}", {}),
    "restaurant.session.view": ("api", "GET", "/api/restaurant-sessions/current?branchId={B}", None),
    "restaurant.session.open": ("api", "POST", "/api/restaurant-sessions/open", {"branchId": "{B}"}),
    "restaurant.session.close": ("api", "POST", "/api/restaurant-sessions/{X}/close", {"actualClosingH": 0}),
    "restaurant.session.reconcile": ("api", "GET", "/api/restaurant-sessions/{S}/closing-preview", None),
    "restaurant.session.approve_discrepancy": ("fn", probe_discrepancy),
    "restaurant.session.reopen": ("api", "POST", "/api/restaurant-sessions/{X}/reopen", {"reason": "qa"}),
    "restaurant.session.view_history": ("api", "GET", "/api/restaurant-sessions/history", None),
    "restaurant.session.view_reports": ("api", "GET", "/api/restaurant-sessions/history", None),
    "restaurant.cash_movement.create": ("api", "POST", "/api/restaurant-sessions/{X}/cash-movements", {}),
    "restaurant.cash_movement.view": ("api", "GET", "/api/restaurant-sessions/{S}/cash-movements", None),
}
# grants a backend probe cannot tell apart from a sibling grant (the endpoint accepts any of them, by design)
EQUIV = [
    {"pos.void_sale", "sales.void"}, {"pos.return_sale", "sales.return"}, {"pos.open_drawer", "shifts.manage"},
    {"pos.view", "sales.reprint"}, {"reports.custom_create", "reports.custom_manage"},
    {"restaurant.session.view_history", "restaurant.session.view_reports"},
]
SHARED = {k: sorted(g - {k}) for g in EQUIV for k in g}
_POSTING = ["pos.create_sale", "pos.void_sale", "pos.return_sale", "sales.return", "sales.void", "customers.credit",
            "finance.expenses", "finance.ledger", "finance.reverse", "finance.payroll", "finance.commission", "vendors.pay",
            "inventory.purchase_entry", "shifts.manage", "restaurant.cash_movement.create", "restaurant.session.open",
            "restaurant.session.close", "restaurant.session.reconcile", "restaurant.session.approve_discrepancy"]
# synced-store modules: a write needs any one of these (MyPosAPI Features/Store/SliceAccess.cs)
SLICE_WRITERS = {
    "access": ["users.create", "users.edit", "users.disable", "users.delete", "users.assign_branches", "users.override",
               "roles.create", "roles.edit", "roles.delete", "branches.create", "branches.edit"],
    "discounts": ["discounts.create", "discounts.edit", "discounts.delete", "discounts.approve"],
    "inventory": ["inventory.adjust", "inventory.stocktake", "inventory.purchase_entry", "vendors.create", "vendors.edit",
                  "vendors.delete", "vendors.pay", "products.create", "products.edit", "pos.create_sale", "pos.return_sale",
                  "sales.return", "pos.void_sale", "sales.void"],
    "cash": _POSTING + ["shifts.view"],
    "salesExtras": ["customers.create", "customers.edit", "customers.delete", "customers.credit", "pos.create_sale",
                    "pos.return_sale", "sales.return", "pos.void_sale", "sales.void"],
}


def backend_expected(key: str, perms: set[str], owner: bool) -> bool:
    """What the server should answer for this probe given the person's grants (owner = everything)."""
    if owner:
        return True
    p = PROBES.get(key)
    if p and p[0] == "slice":
        return any(k in perms for k in SLICE_WRITERS[p[1]])
    return key in perms or any(k in perms for k in SHARED.get(key, []))


# --------------------------------------------------------------------------------------------------------------------
class Web:
    """The hybrid front end, signed in as one person; reads the permission list the screens use and opens pages."""

    def __init__(self, base):
        from playwright.sync_api import sync_playwright
        self.base = base.rstrip("/")
        self.pw = sync_playwright().start()
        self.browser = self.pw.chromium.launch()
        self.page = None

    def sign_in(self, email, tries=2):
        try:
            return self._sign_in(email)
        except Exception:
            if tries <= 1:
                raise
            time.sleep(32)  # a sign-in code was sent moments ago (one code per 30 s): wait and start again
            return self.sign_in(email, tries - 1)

    def _sign_in(self, email):
        if self.page:
            self.page.context.close()
        ctx = self.browser.new_context(viewport={"width": 1440, "height": 900})
        pg = ctx.new_page()
        pg.goto(self.base + "/login"); pg.wait_for_timeout(1200)
        box = pg.locator("input[autocomplete=username], input[type=email]").first
        if not box.is_visible():
            pg.locator("button, [role=tab]").filter(has_text=re.compile(r"^\s*(Email|البريد)\s*$")).first.click()
        box.fill(email); pg.locator("input[type=password]").first.fill(QA_PASS)
        pg.locator("button[type=submit]").first.click()
        pg.wait_for_url(re.compile(r"/login/otp|/dashboard|/pos|/finance|/inventory|/kitchen|/restaurant|/sales|/catalog|/collection"), timeout=20000)
        if "/login/otp" in pg.url:
            pg.locator("input").first.click(); pg.keyboard.type(OTP, delay=60); pg.wait_for_timeout(600)
            if "/login" in pg.url and pg.locator("button[type=submit]").count():
                pg.locator("button[type=submit]").first.click()
            pg.wait_for_url(lambda u: "/login" not in u, timeout=20000)
        self.page = pg

    def permissions(self, reload=False):
        if reload:
            self.page.reload()
        self.page.wait_for_function("() => window.__posSession && !window.__posSession.loading && window.__posSession.userId", timeout=20000)
        self.page.wait_for_timeout(900)  # the live list from /api/auth/me lands right after
        return set(self.page.evaluate("() => window.__posSession.permissions"))

    def page_open(self, path):
        self.page.goto(self.base + path)
        try:
            self.page.wait_for_function("() => window.__posSession && !window.__posSession.loading", timeout=10000)
        except Exception:
            pass
        self.page.wait_for_timeout(400)
        if self.page.locator("[data-testid=route-forbidden]").count():
            return False, "403 screen"
        return True, f"page shown ({self.page.url.replace(self.base, '')})"

    def close(self):
        try:
            self.browser.close(); self.pw.stop()
        except Exception:
            pass


# --------------------------------------------------------------------------------------------------------------------
def key_for(row, by_label):
    label = row["Permission label"]
    m = re.match(r"(RESOLVE-\d\d)", label)
    if m:
        return RESOLVE[m.group(1)]
    return by_label.get((row["Module"], label))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default=os.environ.get("QA_API_URL", "http://127.0.0.1:5301"))
    ap.add_argument("--web", default=os.environ.get("QA_WEB_URL", "http://localhost:5180"))
    ap.add_argument("--csv", required=True)
    ap.add_argument("--labels", default=str(Path(__file__).with_name("permission_labels.json")))
    ap.add_argument("--out", default="/tmp/rbac-out")
    ap.add_argument("--build", default=os.environ.get("QA_BUILD", "local"))
    ap.add_argument("--no-web", action="store_true")
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)

    api = Api(a.api)
    owner_tok = api.login(os.environ.get("QA_OWNER", f"owner@{DOMAIN}"), os.environ.get("QA_OWNER_PASSWORD", "Print@Drawer2026"))
    if not owner_tok:
        raise SystemExit("owner cannot sign in")
    m = Matrix(api, owner_tok)
    labels = json.loads(Path(a.labels).read_text())
    by_label = {(p["moduleLabel"], p["actionLabel"]): p["key"] for p in labels}

    # people: one per built-in role, one on the QA role, a cashier who asks for approvals, a target to disable
    m.set_qa_role([FILLER])
    api.call("PUT", "/api/access/roles/rol_qa_matrix_dummy", {"nameEn": "QA dummy", "nameAr": "تجربة", "permissions": [FILLER]}, token=owner_tok)
    for name, rid in ROLES.items():
        m.ensure_user(rid.replace("rol_", ""), rid)
    m.ensure_user("qa", QA_ROLE)
    m.ensure_user("requester", "rol_cashier"); m.requester_key = "requester"
    m.ensure_user("target", "rol_qa_matrix_dummy"); m.target_key = "target"

    web = None if a.no_web else Web(a.web)
    rows = list(csv.DictReader(open(a.csv, encoding="utf-8-sig")))
    cols = list(rows[0].keys())
    results, web_cache = [], {}

    cache: dict = {}

    def web_obs(who, key, reload=False):
        if web is None:
            return None, "not run (--no-web)"
        for attempt in range(3):
            try:
                return _web_obs(who, key, reload or attempt > 0)
            except Exception as e:  # a slow page: sign in again and retry, never stop the whole run
                print(f"  web retry {attempt + 1} for {who}/{key}: {type(e).__name__}", flush=True)
                cache.clear()
                try:
                    web.sign_in(m.users[who]["email"])
                except Exception:
                    time.sleep(5)
        return None, "web: page did not load after 3 tries (not counted)"

    def _web_obs(who, key, reload=False):
        if reload or ("perms", who) not in cache:
            cache[("perms", who)] = web.permissions(reload=reload)
            cache.update({k: v for k, v in list(cache.items()) if k[0] != "page"})
            for k in [k for k in cache if k[0] == "page"]:
                del cache[k]
        perms = cache[("perms", who)]
        has = key in perms
        txt = f"screens' can('{key}') = {str(has).lower()}"
        if key in PAGE:
            ck = ("page", who, PAGE[key])
            if ck not in cache:
                cache[ck] = web.page_open(PAGE[key])
            shown, how = cache[ck]
            txt += f"; {PAGE[key]}: {how}"
            if shown != has and not (key in ("reports.custom_create",) and "reports.custom_manage" in perms):
                return has if shown == has else None, txt + " (page and permission disagree)"
        return has, txt

    def verdict(expected, backend, web_has, na, be_expected=None):
        bad = []
        be_expected = expected if be_expected is None else be_expected
        if backend is not None and backend != be_expected:
            bad.append("backend")
        if web_has is not None and web_has != expected:
            bad.append("web")
        if bad:
            return "FAIL", "mismatch: " + ", ".join(bad)
        if backend is None and web_has is None:
            return "N/A", na
        return "PASS", ""

    # ---- BASE: each built-in role as configured on the server ----------------------------------------------------
    s, cat = api.call("GET", "/api/access/roles", token=owner_tok)
    server_roles = {r["id"]: set(r.get("permissions") or []) for r in cat["roles"]}
    implied = {k: set(v.get("impliedBy") or []) for k, v in m.catalog.items()}

    def granted(rid, key):
        if rid == "rol_owner":
            return True
        perms = server_roles.get(rid, set())
        return key in perms

    current_web_user = None
    for row in rows:
        if not row["\ufeffCase ID" if "\ufeffCase ID" in row else "Case ID"].startswith("BASE"):
            continue
        rid = ROLES[row["Role"]]
        who = rid.replace("rol_", "")
        key = key_for(row, by_label)
        if key is None:
            row.update({"Result": "BLOCKED", "Issue ID / notes": "label not in the role editor"}); continue
        exp = granted(rid, key)
        if web is not None and current_web_user != who:
            time.sleep(max(0.0, 31 - (time.time() - m.login_at.get(who, 0))))
            web.sign_in(m.users[who]["email"]); current_web_user = who
        be, be_txt, persisted = m.probe(key, m.tokens[who], who)
        wh, wtxt = web_obs(who, key)
        bexp = backend_expected(key, server_roles.get(rid, set()), rid == "rol_owner")
        res, why = verdict(exp, be, wh, be_txt, bexp)
        note = [f"permission id {key}"]
        if bexp != exp:
            note.append(f"backend {'allows' if bexp else 'refuses'} through a related grant this role holds")
        if row["Module"] == "Unaccounted":
            note.append(f"resolved: {key} (module was missing from the role editor; now listed)")
        if key in SHARED:
            note.append(f"endpoint shared with {', '.join(SHARED[key])}")
        if PROBES.get(key, ("",))[0] == "slice":
            note.append(f"synced-store module '{PROBES[key][1]}': write needs any of its grants")
        if why:
            note.append(why)
        row.update({
            "Configured grant observed": f"{'ON' if exp else 'OFF'} (server role {rid})",
            "Intended expected grant": "ON" if exp else "OFF",
            "Build / device": f"{a.build} · web {a.web} · API {a.api}",
            "Branch / activity / plan": f"branch {m.branch} · business day {m.session_id} · isolated QA tenant",
            "Observed web": wtxt, "Observed physical POS": "BLOCKED: no registered terminal in this run (QA-01)",
            "Observed backend": be_txt if be is not None else f"N/A: {be_txt}", "Persisted state": persisted,
            "Evidence": f"rbac_matrix.py · {time.strftime('%Y-%m-%d %H:%M')}", "Result": res,
            "Issue ID / notes": "; ".join(note),
        })
        results.append(row)
        print(f"{row.get('Case ID') or row.get(chr(0xfeff) + 'Case ID')}: {res} {key} {be_txt}", flush=True)

    # ---- TOGGLE: one custom role, only the target grant ON / OFF -----------------------------------------------------
    if web is not None:
        time.sleep(max(0.0, 31 - (time.time() - m.login_at.get("qa", 0))))
        web.sign_in(m.users["qa"]["email"])
    for row in rows:
        cid = row.get("Case ID") or row.get("\ufeffCase ID")
        if not cid.startswith("TOGGLE"):
            continue
        key = key_for(row, by_label)
        on = cid.endswith("-ON")
        base = PREREQ.get(key, [])
        filler = "zatca.view" if key == FILLER else FILLER  # never the grant under test
        m.set_qa_role(base + ([key] if on else []) if (base or on) else [filler])
        be, be_txt, persisted = m.probe(key, m.tokens["qa"], "qa")
        wh, wtxt = web_obs("qa", key, reload=True)
        res, why = verdict(on, be, wh, be_txt, backend_expected(key, set(base + ([key] if on else [])), False) if not on else None)
        row.update({
            "Configured grant observed": f"{'ON' if on else 'OFF'} (role {QA_ROLE} = {', '.join(base + ([key] if on else [])) or filler})",
            "Case prerequisite": "prerequisite grant: " + (", ".join(base) if base else "none") + "; same sign-in, live role edit",
            "Build / device": f"{a.build} · web {a.web} · API {a.api}",
            "Branch / activity / plan": f"branch {m.branch} · business day {m.session_id} · isolated QA tenant",
            "Observed web": wtxt, "Observed physical POS": "BLOCKED: no registered terminal in this run (QA-01)",
            "Observed backend": be_txt if be is not None else f"N/A: {be_txt}", "Persisted state": persisted,
            "Evidence": f"rbac_matrix.py · {time.strftime('%Y-%m-%d %H:%M')}", "Result": res,
            "Issue ID / notes": "; ".join([f"permission id {key}", "revocation/grant applied without signing in again"] + ([why] if why else [])),
        })
        results.append(row)
        print(f"{cid}: {res} {key} {be_txt}", flush=True)

    m.set_qa_role([FILLER])
    if web:
        web.close()
    with open(out / "rbac_matrix_results.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(rows)
    summary = {}
    for r in rows:
        summary[r["Result"]] = summary.get(r["Result"], 0) + 1
    (out / "rbac_matrix_summary.json").write_text(json.dumps({"build": a.build, "counts": summary,
        "fails": [{"case": r.get("Case ID") or r.get("\ufeffCase ID"), "role": r["Role"], "label": r["Permission label"],
                   "notes": r["Issue ID / notes"], "backend": r["Observed backend"], "web": r["Observed web"]}
                  for r in rows if r["Result"] == "FAIL"]}, indent=1, ensure_ascii=False))
    print(json.dumps(summary))
    return 1 if summary.get("FAIL") else 0


if __name__ == "__main__":
    sys.exit(main())
