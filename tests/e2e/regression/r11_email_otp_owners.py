"""EMAIL-OTP + MULTI-OWNER (API level). Needs MyPosAPI on :5301 with Auth__UseFixedDevOtp=false, the default email
account in Ayn pointing at a local mail sink (python3 -m aiosmtpd -n -l 127.0.0.1:1025, or /tmp/sink.py writing
/tmp/mailsink/*.eml), client pos1 with khalid@najd.sa / Nazad@1234. Checks: the code arrives by email (fast), the
emailed code signs in, 1234 is refused, a second owner can be added and sign in, the last owner cannot be demoted,
an email used at another client is refused."""
import json, time, urllib.request, glob, email, re, os
B='http://127.0.0.1:5301'
def call(path, body=None, token=None, method=None):
    h={'Content-Type':'application/json','Host':'pos1.wateeq.com'}
    if token: h['Authorization']='Bearer '+token
    req=urllib.request.Request(B+path, data=None if body is None else json.dumps(body).encode(), headers=h, method=method or ('POST' if body is not None else 'GET'))
    t=time.time()
    try: r=urllib.request.urlopen(req, timeout=30); return r.status, json.loads(r.read() or b'null'), time.time()-t
    except urllib.error.HTTPError as e: return e.code, e.read()[:300], time.time()-t
def last_code(email_to, since):
    for _ in range(40):
        files=sorted(f for f in glob.glob('/tmp/mailsink/*.eml') if os.path.getmtime(f)>=since)
        for f in reversed(files):
            m=email.message_from_bytes(open(f,'rb').read())
            if email_to in (m['To'] or ''):
                return re.match(r'(\d{4,8})', m['Subject']).group(1), time.time()-since, m, f
        time.sleep(0.1)
    return None, None, None, None
def login(user, pw):
    t0=time.time()
    st, r, dt = call('/api/auth/login', {'identifier':user,'password':pw})
    print(f'  login step 1: {st} in {dt*1000:.0f} ms, devMode={r.get("devMode") if isinstance(r,dict) else r}')
    code, after, m, f = last_code(user, t0)
    print(f'  email arrived {after*1000 if after else -1:.0f} ms after the request; subject: {m["Subject"] if m else None}')
    st, r, _ = call('/api/auth/verify', {'challengeId': r['challengeId'], 'code': code})
    print('  verify with emailed code:', st)
    return (r or {}).get('accessToken'), f
print('Owner 1 (khalid):'); tok, f = login('khalid@najd.sa','Nazad@1234')
print('Owner 1 again (warm):'); tok, f = login('khalid@najd.sa','Nazad@1234')
print('  wrong code refused:', call('/api/auth/verify', {'challengeId': call('/api/auth/login', {'identifier':'khalid@najd.sa','password':'Nazad@1234'})[1]['challengeId'], 'code':'1234'})[0])
# second owner through the users endpoint (what the POS Users page calls)
st, r, _ = call('/api/users', {'email':'fahad.owner2@najd.test','nameEn':'Second Owner','nameAr':'المالك الثاني','roleId':'rol_owner','status':'active','password':'Owner2Pass!','branchIds':['1']}, tok)
print('create 2nd owner:', st, r)
print('Owner 2:'); tok2, _ = login('fahad.owner2@najd.test','Owner2Pass!')
st, me, _ = call('/api/auth/me', None, tok2); print('  /me:', st, me.get('roleId') if isinstance(me,dict) else me)
st, r, _ = call('/api/users/x', {'previousEmail':'khalid@najd.sa','email':'khalid@najd.sa','nameEn':'Khalid Al Harbi','roleId':'rol_cashier','status':'active'}, tok2, 'PUT')
print('demote owner 1 while owner 2 exists:', st)
st, r, _ = call('/api/users/x', {'previousEmail':'fahad.owner2@najd.test','email':'fahad.owner2@najd.test','nameEn':'Second Owner','roleId':'rol_cashier','status':'active'}, tok2, 'PUT')
print('demote the last owner:', st, r)
st, r, _ = call('/api/users/x', {'previousEmail':'khalid@najd.sa','email':'khalid@najd.sa','nameEn':'Khalid Al Harbi','roleId':'rol_owner','status':'active'}, tok2, 'PUT'); print('restore owner 1:', st)
st, r, _ = call('/api/users', {'email':'sara@sufra.sa','nameEn':'Dup','roleId':'rol_cashier'}, tok); print('email used at another client:', st, r)
