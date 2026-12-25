"""Screen sizes: every page people see is checked at the sizes the product supports (phones 360–430, tablets 768 /
1024 / 1180, desktop 1440, in English and Arabic). Without signing in: sign-in, registration, forgot password,
terms. With the QA account (QA_SIGNIN_EMAIL, default owner@alnoor.sa / QA_SIGNIN_PASSWORD / QA_OTP_CODE, staging): the main app pages too.

A page fails when it can be dragged sideways, or a button / field sticks out of the screen."""
from __future__ import annotations

import os
from pathlib import Path

from playwright.sync_api import sync_playwright

from .common import Check, Result

SIZES = [("phone", 360, 720), ("phone", 390, 844), ("phone", 430, 932), ("tablet", 768, 1024), ("tablet", 1024, 768),
         ("tablet", 1180, 820), ("desktop", 1440, 900)]
PUBLIC = ["/login", "/register", "/forgot-password", "/legal/terms"]
INSIDE = ["/dashboard", "/pos", "/sales", "/customers", "/products", "/reports", "/settings"]

C = {
    "phone": Check("RES-MOD-01", "Moderate", "Frontend", "Pages do not fit phone screens (360–430 px)",
                   "Sideways scrolling and controls outside the screen, English and Arabic",
                   "Open each page at 360×720, 390×844, 430×932", "Nothing scrolls sideways, every control inside the screen",
                   "FO · the page named in the finding (fixed widths, min-w-*, long words without break-words)"),
    "tablet": Check("RES-MOD-02", "Moderate", "Frontend", "Pages do not fit tablet screens (768 / 1024 / 1180)",
                    "Same checks at tablet sizes, portrait and landscape", "Open each page at 768×1024, 1024×768, 1180×820",
                    "Nothing scrolls sideways, every control inside the screen", "FO · the page named in the finding"),
    "desktop": Check("RES-MIN-01", "Minor", "Frontend", "Pages do not fit the desktop screen (1440)",
                     "Same checks at 1440×900", "Open each page at 1440×900", "Nothing scrolls sideways",
                     "FO · the page named in the finding"),
}

MEASURE = """() => {
  const w = document.documentElement.clientWidth;
  const root = document.getElementById('root') || document.body;
  const sideways = Math.max(document.documentElement.scrollWidth, root.scrollWidth) - w;
  const out = [];
  for (const el of document.querySelectorAll('button, input, select, textarea, a[href]')) {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none' || el.closest('[aria-hidden=true], .sr-only')) continue;
    /* Inside a row that is meant to scroll sideways (chips, tabs, tables): off-screen there is by design. */
    let p = el.parentElement, scrolls = false;
    while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if ((o === 'auto' || o === 'scroll') && p.scrollWidth > p.clientWidth) { scrolls = true; break; } p = p.parentElement; }
    if (scrolls) continue;
    if (r.right > w + 2 || r.left < -2) out.push((el.getAttribute('aria-label') || el.innerText || el.name || el.tagName).trim().slice(0, 40));
  }
  return { sideways, out: out.slice(0, 5) };
}"""


def _sign_in(page, base):
    email = os.environ.get("QA_SIGNIN_EMAIL") or "owner@alnoor.sa"
    pw, code = os.environ.get("QA_SIGNIN_PASSWORD"), os.environ.get("QA_OTP_CODE")
    if not (pw and code):
        return False
    page.goto(base + "/login"); page.wait_for_timeout(1500)
    box = page.locator("input[autocomplete=username]").first
    if not box.is_visible():  # phones open on the PIN tab
        page.locator("button, [role=tab]").filter(has_text=__import__("re").compile(r"^\s*(Email|البريد)\s*$")).first.click()
        page.wait_for_timeout(200)
    box.fill(email)
    page.locator("input[type=password]").first.fill(pw)
    page.locator("button[type=submit]").first.click(); page.wait_for_timeout(2500)
    boxes = page.locator("input")
    if boxes.count() >= len(code):
        for i, ch in enumerate(code):
            boxes.nth(i).fill(ch)
    elif boxes.count():
        boxes.first.fill(code)
    page.keyboard.press("Enter")
    page.wait_for_timeout(3500)
    gate = page.get_by_test_id("terms-tick")
    if gate.count():
        gate.check(force=True); page.get_by_test_id("terms-accept").click(); page.wait_for_timeout(800)
    return "/login" not in page.url and "/otp" not in page.url


def run(base: str, out: Path) -> list[Result]:
    base = base.rstrip("/")
    problems = {"phone": [], "tablet": [], "desktop": []}
    checked = {"phone": 0, "tablet": 0, "desktop": 0}
    signed_in_pages = 0
    with sync_playwright() as p:
        b = p.chromium.launch()
        try:
            for lang in ("en", "ar"):
                for kind, w, h in SIZES:
                    ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=kind != "desktop", has_touch=kind != "desktop",
                                        locale="ar-SA" if lang == "ar" else "en-GB")
                    ctx.add_init_script(f"try{{localStorage.setItem('app.language','{lang}')}}catch(e){{}}")
                    page = ctx.new_page()
                    pages = list(PUBLIC)
                    if lang == "en" and _sign_in(page, base):
                        pages += INSIDE
                    for path in pages:
                        page.goto(base + path); page.wait_for_timeout(1800)
                        if path in INSIDE:
                            signed_in_pages += 1
                        m = page.evaluate(MEASURE)
                        checked[kind] += 1
                        if m["sideways"] > 2 or m["out"]:
                            what = f"{path} {w}×{h} {lang}: " + (f"scrolls sideways {m['sideways']}px" if m["sideways"] > 2 else "") + \
                                   (f" outside: {', '.join(m['out'])}" if m["out"] else "")
                            problems[kind].append(what)
                            if len(problems[kind]) <= 3:
                                shot = out / f"res-{kind}-{w}x{h}-{lang}-{path.strip('/').replace('/', '-') or 'home'}.png"
                                page.screenshot(path=str(shot))
                    ctx.close()
        finally:
            b.close()
    note = "" if signed_in_pages else " (sign-in pages only: set QA_SIGNIN_EMAIL, QA_SIGNIN_PASSWORD and QA_OTP_CODE to check inside the app)"
    return [Result(C[k], "fail" if problems[k] else "pass",
                   ("; ".join(problems[k][:6]) if problems[k] else f"{checked[k]} page views fit.") + note)
            for k in ("phone", "tablet", "desktop")]
