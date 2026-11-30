import getpass
import http.cookiejar
import json
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:5011"
USERNAME = "ca_phase3f_test"

jar = http.cookiejar.CookieJar()
client = urllib.request.build_opener(
    urllib.request.HTTPCookieProcessor(jar)
)

def call(path, payload=None, opener=None, headers=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        BASE + path,
        data=data,
        headers={
            "Content-Type": "application/json",
            **(headers or {})
        },
        method="POST" if data is not None else "GET"
    )
    try:
        with (opener or client).open(req, timeout=30) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)

def login(password):
    return call("/api/auth/login", {
        "username": USERNAME,
        "password": password
    })

old_password = getpass.getpass("Password lama akun uji: ")
new_password = getpass.getpass("Password baru akun uji: ")
confirm = getpass.getpass("Konfirmasi password baru: ")

if new_password != confirm or new_password == old_password:
    raise SystemExit("Password baru tidak valid atau tidak cocok.")

print("\n1. LOGIN PASSWORD LAMA")
status, body = login(old_password)
print("HTTP:", status, "CODE:", body.get("code"))

if status != 200 or not body.get("success"):
    raise SystemExit("STOP: Login awal gagal.")

session_cookie = next(
    (c.value for c in jar if c.name == "core_session"),
    None
)
csrf_cookie = next(
    (c.value for c in jar if c.name == "core_csrf"),
    None
)

if not session_cookie or not csrf_cookie:
    raise SystemExit("STOP: Session atau CSRF cookie tidak ditemukan.")

print("\n2. CHANGE PASSWORD")
status, body = call(
    "/api/auth/change-password",
    {
        "username": USERNAME,
        "current_password": old_password,
        "new_password": new_password
    },
    headers={
        "Origin": BASE,
        "X-CSRF-Token": csrf_cookie
    }
)
print("HTTP:", status, "CODE:", body.get("code"))

if status != 200 or not body.get("success"):
    raise SystemExit("STOP: Change Password gagal.")

print("\n3. VALIDASI SESSION LAMA")
old_session_client = urllib.request.build_opener()
status, body = call(
    "/api/auth/session",
    opener=old_session_client,
    headers={
        "Cookie": "core_session=" + session_cookie
    }
)
print("HTTP:", status, "CODE:", body.get("code"))
session_revoked = status == 401

print("\n4. LOGIN PASSWORD LAMA")
jar.clear()
status, body = login(old_password)
print("HTTP:", status, "CODE:", body.get("code"))
old_rejected = status == 401

print("\n5. LOGIN PASSWORD BARU")
jar.clear()
status, body = login(new_password)
print("HTTP:", status, "CODE:", body.get("code"))
new_accepted = status == 200 and body.get("success") is True

print("\nPHASE 3F1 RESULTS")
print("Old session revoked:", session_revoked)
print("Old password rejected:", old_rejected)
print("New password accepted:", new_accepted)

if all([session_revoked, old_rejected, new_accepted]):
    print("PHASE 3F1 HTTP CHANGE PASSWORD: PASS")
else:
    print("PHASE 3F1 HTTP CHANGE PASSWORD: FAIL")
