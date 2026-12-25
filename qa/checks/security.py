"""Security checks against a running environment (production or staging), from the outside, like an attacker would
probe it. Every check is read-only and harmless: no data is written, no account is locked (the sign-in probes use an
address that does not exist), and the brute-force probe runs last so its rate limit cannot affect the others.

IDs are fixed (SEC-…): a finding keeps its GitHub issue until it passes again."""
from __future__ import annotations

import base64, hashlib, hmac, json, socket, ssl, time, urllib.error, urllib.request, uuid
from datetime import datetime, timezone
from urllib.parse import urlparse

from .common import Check, Result

C = {}


def check(id, severity, title, checks, steps, expected, fix):
    C[id] = Check(id, severity, "Security", title, checks, steps, expected, fix)


check("SEC-MAJ-01", "Major", "SQL injection: the API reacts to SQL in sign-in or search fields",
      "Classic, error-based and time-based SQL injection in the sign-in, forgot-password and sign-up fields and in the client name (Host)",
      "POST /api/auth/login with ' OR 1=1--, a quote, ;SELECT pg_sleep(6)-- … in identifier and password; same in forgot-password; Host with a quote",
      "Every probe answers 4xx in normal time, without database error text",
      "API · the endpoint named in the finding: use parameters (SqlKata / Dapper @params), never string-built SQL")
check("SEC-MAJ-02", "Major", "The database port is open to the internet",
      "TCP connect from the internet to PostgreSQL 5432 and SQL Server 1433 on the server",
      "Open a TCP connection to <server>:5432 and :1433 (3 s timeout)",
      "Both refused or timed out",
      "Server · compose.yml ports (127.0.0.1 only) and the firewall (ufw: only 22, 80, 443); cloud security group")
check("SEC-MAJ-03", "Major", "Secret or configuration files can be downloaded",
      "/.env, /.git/config, appsettings*.json, web.config, mypos.json, backups/ on every address",
      "GET each path on the POS, API and Ayn addresses",
      "None returns the file (the app page or 404 is fine)",
      "Server · nginx site (deny dotfiles and *.json config), deploy folder layout")
check("SEC-MAJ-04", "Major", "Protected data answers without signing in",
      "Sales, users, customers, store, Ayn client list, backups, server details: without a token",
      "GET each endpoint with no Authorization header",
      "401 or 403 (or 404) for every one",
      "API · the endpoint group named in the finding needs RequireAuthorization()")
check("SEC-MAJ-05", "Major", "A forged sign-in token is accepted",
      "JWT with alg none, and a JWT signed with a guessed key ('secret')",
      "GET /api/auth/me and /api/sa/server/details with each forged token",
      "401 for both",
      "API · Program.cs JWT validation (ValidateIssuerSigningKey, ValidAlgorithms)")
check("SEC-MAJ-06", "Major", "Plain HTTP is served instead of moving to HTTPS",
      "http:// on every address",
      "GET http://<host>/ without following redirects",
      "301/308 to https://",
      "Server · nginx site port-80 block: return 301 https://$host$request_uri")
check("SEC-MOD-01", "Moderate", "An HTTPS certificate expires soon or is not valid",
      "Certificate name and days left on every address",
      "TLS handshake with SNI",
      "Valid for the name, more than 14 days left",
      "Server · certbot renew (cron/systemd timer), nginx ssl_certificate paths")
check("SEC-MOD-02", "Moderate", "Old TLS versions are accepted",
      "TLS 1.0 and 1.1",
      "Handshake forcing TLS 1.0, then 1.1",
      "Both refused",
      "Server · nginx ssl_protocols TLSv1.2 TLSv1.3")
check("SEC-MOD-03", "Moderate", "Security headers are missing",
      "Strict-Transport-Security, X-Content-Type-Options, X-Frame-Options or CSP frame-ancestors, Referrer-Policy",
      "GET / on the POS and Ayn addresses",
      "All four present",
      "Server · nginx site (add_header … always) or the web container's nginx.conf")
check("SEC-MOD-04", "Moderate", "Any website may call the API with the user's sign-in (CORS)",
      "Access-Control-Allow-Origin for a foreign Origin",
      "OPTIONS and GET /api/auth/me with Origin: https://evil.example",
      "The foreign origin is not echoed back",
      "API · Program.cs CORS policy (Cors:AllowedOrigins)")
check("SEC-MOD-05", "Moderate", "Repeated wrong passwords are not slowed down",
      "Rate limit on sign-in",
      "15 wrong sign-ins in a row for an address that does not exist",
      "429 (too many requests) before the 15th",
      "API · RateLimiting:AuthPermitLimit, the 'auth' limiter on /api/auth/*")
check("SEC-MOD-06", "Moderate", "Error answers show internal details",
      "Stack traces, exception names, SQL or file paths in error replies",
      "Broken JSON, wrong types and an unknown route to the API",
      "Short error messages only",
      "API · exception handler (ProblemDetails without exception details outside Development)")
check("SEC-MOD-07", "Moderate", "The API's internal documentation is public",
      "Swagger / OpenAPI pages",
      "GET /swagger, /swagger/index.html, /swagger/v1/swagger.json, /openapi/v1.json",
      "Not served",
      "API · Program.cs: map Swagger only in Development")
check("SEC-MIN-01", "Minor", "The server announces its software version",
      "Server and X-Powered-By headers",
      "GET / on every address",
      "No version numbers",
      "Server · nginx server_tokens off; Kestrel AddServerHeader = false")
check("SEC-MOD-08", "Moderate", "Internal app ports are open to the internet",
      "API 5101, POS 8080, Ayn 8090 straight to the containers",
      "TCP connect from the internet",
      "Refused or timed out (only 80/443 through nginx)",
      "Server · compose.yml ports bound to 127.0.0.1, ufw")

SQL_ERRORS = ("npgsql", "postgresexception", "syntax error at or near", "unterminated quoted string", "sqlexception",
              "sqlstate", "pg_catalog", "invalid input syntax", "column \"", "relation \"", "ora-0", "mysql")
LEAKS = ("   at ", "exception:", "stack trace", "npgsql", "system.", "/src/", "c:\\", "microsoft.aspnetcore", "line ")


class Http:
    def __init__(self, timeout=20):
        self.timeout = timeout
        ctx = ssl.create_default_context()
        self.opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx), NoRedirect())

    def go(self, method, url, body=None, headers=None):
        h = {"User-Agent": "NazadSecurityCheck/1.0", "Accept": "application/json, text/html"}
        h.update(headers or {})
        data = None
        if body is not None:
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            h.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(url, method=method, data=data, headers=h)
        t0 = time.monotonic()
        try:
            with self.opener.open(req, timeout=self.timeout) as r:
                return r.status, dict(r.headers), r.read(200_000).decode("utf-8", "replace"), time.monotonic() - t0
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers or {}), (e.read(200_000) or b"").decode("utf-8", "replace"), time.monotonic() - t0
        except Exception as e:  # noqa: BLE001
            return 0, {}, f"{type(e).__name__}: {e}", time.monotonic() - t0


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def jwt(header, payload, key=None):
    b = lambda d: base64.urlsafe_b64encode(json.dumps(d, separators=(",", ":")).encode()).rstrip(b"=").decode()
    head = f"{b(header)}.{b(payload)}"
    if key is None:
        return head + "."
    sig = hmac.new(key.encode(), head.encode(), hashlib.sha256).digest()
    return head + "." + base64.urlsafe_b64encode(sig).rstrip(b"=").decode()


def port_open(host, port, timeout=3.0):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def looks_like_app_page(body):
    b = body.lstrip()[:400].lower()
    return b.startswith("<!doctype html") or b.startswith("<html")


def run(pos: str, api: str, ayn: str | None, server_ip: str | None = None) -> list[Result]:
    http = Http()
    pos, api = pos.rstrip("/"), api.rstrip("/")
    ayn = ayn.rstrip("/") if ayn else None
    sites = [x for x in (pos, api, ayn) if x]
    out: list[Result] = []
    add = lambda cid, status, detail, **extra: out.append(Result(C[cid], status, detail, extra=extra))
    nobody = f"qa-security-{uuid.uuid4().hex[:8]}@nazad.invalid"

    # ---------------------------------------------------------------- SQL injection (error- and time-based)
    payloads = ["'", "' OR '1'='1", "' OR 1=1--", "\" OR \"\"=\"", "admin'--", "1; DROP TABLE x--",
                "' UNION SELECT NULL,NULL--", "x'||(SELECT version())||'"]
    sleepers = ["x' OR pg_sleep(6)--", "x'; SELECT pg_sleep(6)--", "x' AND 1=(SELECT 1 FROM pg_sleep(6))--",
                "x'; WAITFOR DELAY '0:0:6'--"]
    st0, _, _, base_t = http.go("POST", api + "/api/auth/login", {"identifier": nobody, "password": "x"})
    problems = []
    for p in payloads:
        for field in ("identifier", "password"):
            body = {"identifier": nobody, "password": "Wrong#123"}
            body[field] = p if field == "password" else p + nobody
            st, _, txt, _ = http.go("POST", api + "/api/auth/login", body)
            low = txt.lower()
            if st >= 500 or any(e in low for e in SQL_ERRORS):
                problems.append(f"login {field}={p!r} → {st} {txt[:120]!r}")
            if st == 200 and "accesstoken" in low:
                problems.append(f"login {field}={p!r} SIGNED IN")
        st, _, txt, _ = http.go("POST", api + "/api/auth/forgot-password", {"identifier": p + nobody})
        if st >= 500 or any(e in txt.lower() for e in SQL_ERRORS):
            problems.append(f"forgot-password {p!r} → {st} {txt[:120]!r}")
    for p in sleepers:
        st, _, txt, took = http.go("POST", api + "/api/auth/login", {"identifier": p, "password": "x"})
        if took > max(5.0, base_t + 4.5):
            problems.append(f"login identifier {p!r} took {took:.1f}s (normal {base_t:.1f}s): the database ran the sleep")
    host = urlparse(api).hostname or ""
    st, _, txt, _ = http.go("GET", api + "/health", headers={"Host": "x'--." + host})
    if st >= 500 or any(e in txt.lower() for e in SQL_ERRORS):
        problems.append(f"Host header with a quote → {st} {txt[:120]!r}")
    add("SEC-MAJ-01", "fail" if problems else "pass",
        "; ".join(problems[:5]) if problems else f"{len(payloads) * 3 + len(sleepers) + 1} probes: all refused normally, no database error text, no delay.")

    # ---------------------------------------------------------------- ports
    target = server_ip or urlparse(pos).hostname
    if target:
        db_open = [p for p in (5432, 1433) if port_open(target, p)]
        add("SEC-MAJ-02", "fail" if db_open else "pass",
            f"Open to the internet: {', '.join(map(str, db_open))}." if db_open else "5432 and 1433 closed.")
        app_open = [p for p in (5101, 8080, 8090, 5000, 5131) if port_open(target, p)]
        add("SEC-MOD-08", "fail" if app_open else "pass",
            f"Open to the internet: {', '.join(map(str, app_open))}." if app_open else "Only the web ports answer.")

    # ---------------------------------------------------------------- secret files
    paths = ["/.env", "/.env.local", "/.git/config", "/appsettings.json", "/appsettings.Production.json", "/web.config",
             "/mypos.json", "/config/mypos.json", "/backups/", "/.htpasswd", "/docker-compose.yml", "/compose.yml"]
    leaked = []
    for site in sites:
        for path in paths:
            st, _, txt, _ = http.go("GET", site + path)
            if st == 200 and txt.strip() and not looks_like_app_page(txt):
                leaked.append(f"{site}{path} ({len(txt)} bytes)")
    add("SEC-MAJ-03", "fail" if leaked else "pass",
        "Downloadable: " + ", ".join(leaked[:6]) if leaked else f"{len(paths)} paths × {len(sites)} addresses: none served.")

    # ---------------------------------------------------------------- unauthenticated access
    protected = ["/api/sales", "/api/users", "/api/customers", "/api/store/settings", "/api/auth/me", "/api/reports/sales",
                 "/api/superadmin/clients", "/api/sa/backups", "/api/sa/server/details", "/api/superadmin/client-activity"]
    open_ = []
    for path in protected:
        for site in {api, ayn or api}:
            st, _, txt, _ = http.go("GET", site + path)
            if st == 200 and not looks_like_app_page(txt):
                open_.append(f"{site}{path}")
    add("SEC-MAJ-04", "fail" if open_ else "pass",
        "Answered without sign-in: " + ", ".join(open_[:6]) if open_ else f"{len(protected)} endpoints: all refused without a token.")

    # ---------------------------------------------------------------- forged tokens
    now = int(time.time())
    claims = {"sub": "1", "role": "rol_owner", "email": "owner@nazad.invalid", "iat": now, "exp": now + 3600,
              "iss": "nazad-pos", "aud": "nazad-pos-clients"}
    forged = {"alg none": jwt({"alg": "none", "typ": "JWT"}, claims), "key 'secret'": jwt({"alg": "HS256", "typ": "JWT"}, claims, "secret")}
    accepted = []
    for name, tok in forged.items():
        for site, path in ((api, "/api/auth/me"), (ayn or api, "/api/sa/server/details")):
            st, _, txt, _ = http.go("GET", site + path, headers={"Authorization": "Bearer " + tok})
            if st == 200 and not looks_like_app_page(txt):
                accepted.append(f"{name} on {path}")
    add("SEC-MAJ-05", "fail" if accepted else "pass",
        "Accepted: " + ", ".join(accepted) if accepted else "Both forged tokens refused.")

    # ---------------------------------------------------------------- HTTPS
    https_sites = [s for s in sites if s.startswith("https://")]
    if https_sites:
        plain = []
        for s in https_sites:
            st, h, _, _ = http.go("GET", "http://" + s[len("https://"):] + "/")
            loc = h.get("Location") or h.get("location") or ""
            if st not in (301, 302, 307, 308) or not loc.startswith("https://"):
                plain.append(f"{s} → {st} {loc}")
        add("SEC-MAJ-06", "fail" if plain else "pass", "; ".join(plain) if plain else "Every address moves http to https.")

        cert_bad, old_tls = [], []
        for s in https_sites:
            hn = urlparse(s).hostname
            try:
                ctx = ssl.create_default_context()
                with socket.create_connection((hn, 443), timeout=10) as sock, ctx.wrap_socket(sock, server_hostname=hn) as tls:
                    exp = datetime.strptime(tls.getpeercert()["notAfter"], "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
                    days = (exp - datetime.now(timezone.utc)).days
                    if days < 14:
                        cert_bad.append(f"{hn}: {days} days left")
            except Exception as e:  # noqa: BLE001
                cert_bad.append(f"{hn}: {type(e).__name__} {str(e)[:100]}")
            for ver, name in ((ssl.TLSVersion.TLSv1, "1.0"), (ssl.TLSVersion.TLSv1_1, "1.1")):
                try:
                    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                    ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
                    ctx.minimum_version = ver; ctx.maximum_version = ver
                    ctx.set_ciphers("ALL:@SECLEVEL=0")
                    with socket.create_connection((hn, 443), timeout=10) as sock, ctx.wrap_socket(sock, server_hostname=hn):
                        old_tls.append(f"{hn} TLS {name}")
                except Exception:  # noqa: BLE001
                    pass
        add("SEC-MOD-01", "fail" if cert_bad else "pass", "; ".join(cert_bad) if cert_bad else "Valid certificates, more than 14 days left.")
        add("SEC-MOD-02", "fail" if old_tls else "pass", "Accepted: " + ", ".join(old_tls) if old_tls else "TLS 1.0 and 1.1 refused.")

    # ---------------------------------------------------------------- headers, banners
    missing, banners = [], []
    for s in sites:
        st, h, _, _ = http.go("GET", s + "/")
        hl = {k.lower(): v for k, v in h.items()}
        if s in (pos, ayn):
            need = []
            if s.startswith("https://") and "strict-transport-security" not in hl: need.append("Strict-Transport-Security")
            if hl.get("x-content-type-options", "").lower() != "nosniff": need.append("X-Content-Type-Options")
            if "x-frame-options" not in hl and "frame-ancestors" not in hl.get("content-security-policy", ""): need.append("X-Frame-Options")
            if "referrer-policy" not in hl: need.append("Referrer-Policy")
            if need: missing.append(f"{urlparse(s).hostname}: {', '.join(need)}")
        for k in ("server", "x-powered-by", "x-aspnet-version"):
            v = hl.get(k, "")
            if any(c.isdigit() for c in v):
                banners.append(f"{urlparse(s).hostname}: {k}: {v}")
    add("SEC-MOD-03", "fail" if missing else "pass", "; ".join(missing) if missing else "All four headers present.")
    add("SEC-MIN-01", "fail" if banners else "pass", "; ".join(sorted(set(banners))) if banners else "No version numbers announced.")

    # ---------------------------------------------------------------- CORS
    evil = "https://evil.example"
    st, h, _, _ = http.go("OPTIONS", api + "/api/auth/me", headers={"Origin": evil, "Access-Control-Request-Method": "GET"})
    st2, h2, _, _ = http.go("GET", api + "/api/auth/me", headers={"Origin": evil})
    echoed = any((hh.get("Access-Control-Allow-Origin") or hh.get("access-control-allow-origin") or "") in (evil, "*")
                 and (hh.get("Access-Control-Allow-Credentials") or hh.get("access-control-allow-credentials") or "").lower() == "true"
                 for hh in (h, h2)) or any((hh.get("Access-Control-Allow-Origin") or hh.get("access-control-allow-origin") or "") == evil for hh in (h, h2))
    add("SEC-MOD-04", "fail" if echoed else "pass", f"{evil} is allowed." if echoed else "A foreign website is not allowed.")

    # ---------------------------------------------------------------- error details
    leaks = []
    for method, path, body in (("POST", "/api/auth/login", b"{not json"), ("POST", "/api/auth/login", {"identifier": 5, "password": [1]}),
                               ("GET", "/api/does-not-exist-" + uuid.uuid4().hex[:6], None), ("POST", "/api/auth/verify", {"challengeId": "x" * 600, "code": "'"})):
        st, _, txt, _ = http.go(method, api + path, body)
        low = txt.lower()
        hit = [w.strip() for w in LEAKS if w in low and not looks_like_app_page(txt)]
        if hit:
            leaks.append(f"{method} {path} → {st} shows {', '.join(hit[:3])}")
    add("SEC-MOD-06", "fail" if leaks else "pass", "; ".join(leaks) if leaks else "Error replies are short and plain.")

    # ---------------------------------------------------------------- swagger
    docs = []
    for site in {api, ayn or api}:
        for path in ("/swagger", "/swagger/index.html", "/swagger/v1/swagger.json", "/openapi/v1.json"):
            st, _, txt, _ = http.go("GET", site + path)
            low = txt.lower()
            if st == 200 and ("swagger-ui" in low or (not looks_like_app_page(txt) and ('"openapi"' in low or '"swagger"' in low))):
                docs.append(site + path)
    add("SEC-MOD-07", "fail" if docs else "pass", "Public: " + ", ".join(docs) if docs else "Not served.")

    # ---------------------------------------------------------------- brute force (last: it trips the limiter on purpose)
    codes = []
    for _ in range(15):
        st, _, _, _ = http.go("POST", api + "/api/auth/login", {"identifier": nobody, "password": "Wrong#" + uuid.uuid4().hex[:6]})
        codes.append(st)
        if st == 429:
            break
    add("SEC-MOD-05", "pass" if 429 in codes else "fail",
        f"Slowed down after {codes.index(429) + 1} tries (429)." if 429 in codes else f"15 wrong sign-ins, never slowed: {sorted(set(codes))}.")
    return out
