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
    request = urllib.request.Request(
        BASE + path,
        data=data,
        headers={
            "Content-Type": "application/json",
            "Origin": BASE,
            **(headers or {})
        },
        method="POST" if payload is not None else "GET"
    )
    try:
        with (opener or client).open(request, timeout=30) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)

def login(password, opener=None):
    return call("/api/auth/login", {
        "username": USERNAME,
        "password": password
    }, opener=opener)

old_password = getpass.getpass("Password saat ini akun uji: ")
new_password = getpass.getpass("Password baru setelah reset: ")
confirm = getpass.getpass("Konfirmasi password baru: ")

if new_password != confirm or new_password == old_password:
    raise SystemExit("STOP: Password baru tidak cocok atau sama dengan password lama.")

print("\n1. LOGIN SEBELUM RESET")
status, response = login(old_password)
print("HTTP:", status, "CODE:", response.get("code"))

if status != 200 or not response.get("success"):
    raise SystemExit("STOP: Login awal gagal.")

session_cookie = next(
    (cookie.value for cookie in jar if cookie.name == "core_session"),
    None
)

if not session_cookie:
    raise SystemExit("STOP: Session cookie tidak ditemukan.")

otp = getpass.getpass("\nMasukkan 6 digit OTP dari email: ")

print("\n2. VERIFY OTP")
status, response = call("/api/auth/forgot-password/verify", {
    "identifier": USERNAME,
    "code": otp
})

print("HTTP:", status, "CODE:", response.get("code"))
del otp

if status != 200 or not response.get("success"):
    raise SystemExit("STOP: OTP tidak berhasil diverifikasi.")

reset_token = response.get("reset_token")
if not reset_token:
    raise SystemExit("STOP: Reset token tidak tersedia.")

print("\n3. RESET PASSWORD")
status, response = call("/api/auth/forgot-password/reset", {
    "reset_token": reset_token,
    "new_password": new_password
})
del reset_token

print("HTTP:", status, "CODE:", response.get("code"))

if status != 200 or not response.get("success"):
    raise SystemExit(
        "STOP: Reset tidak berhasil. Jangan langsung ulangi OTP."
    )

print("\n4. VALIDASI SESSION LAMA")
status, response = call(
    "/api/auth/session",
    opener=urllib.request.build_opener(),
    headers={"Cookie": "core_session=" + session_cookie}
)
revoked = status == 401
print("HTTP:", status, "CODE:", response.get("code"))

print("\n5. LOGIN PASSWORD LAMA")
old_client = urllib.request.build_opener()
status, response = login(old_password, opener=old_client)
old_rejected = status == 401
print("HTTP:", status, "CODE:", response.get("code"))

print("\n6. LOGIN PASSWORD BARU")
new_client = urllib.request.build_opener()
status, response = login(new_password, opener=new_client)
new_accepted = status == 200 and response.get("success") is True
print("HTTP:", status, "CODE:", response.get("code"))

print("\nPHASE 3F2 RESULTS")
print("Old session revoked:", revoked)
print("Old password rejected:", old_rejected)
print("New password accepted:", new_accepted)

if all([revoked, old_rejected, new_accepted]):
    print("PHASE 3F2 HTTP PASSWORD RESET: PASS")
else:
    print("PHASE 3F2 HTTP PASSWORD RESET: FAIL")
