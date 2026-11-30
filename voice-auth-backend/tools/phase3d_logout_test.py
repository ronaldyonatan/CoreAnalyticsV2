import getpass
import http.cookiejar
import json
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:5011"

cookies = http.cookiejar.CookieJar()
client = urllib.request.build_opener(
    urllib.request.HTTPCookieProcessor(cookies)
)

def call(path, method="GET", data=None, headers=None):
    body = json.dumps(data).encode() if data is not None else None
    headers = dict(headers or {})

    if body is not None:
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(
        BASE + path,
        data=body,
        headers=headers,
        method=method
    )

    try:
        with client.open(req, timeout=30) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        try:
            result = json.loads(error.read())
        except (ValueError, UnicodeDecodeError):
            result = {}
        return error.code, result


username = input("Username CoreAnalytics: ").strip()
password = getpass.getpass("Password CoreAnalytics: ")

try:
    status, result = call(
        "/api/auth/login",
        "POST",
        {"username": username, "password": password}
    )
finally:
    del password

print("LOGIN:", status, result.get("code"))

if status != 200 or not result.get("success"):
    print("STOP: Login gagal.")
    raise SystemExit(1)

# Simpan token cookie hanya di memori.
original_cookies = {
    cookie.name: cookie.value
    for cookie in cookies
}

csrf = original_cookies.get("core_csrf")

if not csrf:
    print("STOP: CSRF cookie tidak ditemukan.")
    raise SystemExit(1)

status, result = call("/api/auth/session")
print("SESSION BEFORE:", status, result.get("code"))

if status != 200 or not result.get("success"):
    raise SystemExit("STOP: Session tidak valid.")

# Logout dengan perlindungan CSRF yang benar.
status, result = call(
    "/api/auth/logout",
    "POST",
    {},
    {
        "Origin": BASE,
        "X-CSRF-Token": csrf
    }
)

print("LOGOUT:", status, result.get("code"))

# Periksa token lama secara eksplisit, bukan
# hanya cookie yang sudah dihapus browser.
old_cookie = "; ".join(
    f"{name}={value}"
    for name, value in original_cookies.items()
)

check_status, check_result = call(
    "/api/auth/session",
    headers={"Cookie": old_cookie}
)

print(
    "OLD SESSION AFTER LOGOUT:",
    check_status,
    check_result.get("code")
)

if (
    status == 200
    and result.get("code") == "LOGGED_OUT"
    and check_status == 401
):
    print("LOGOUT REVOCATION: PASS")
else:
    print("LOGOUT REVOCATION: NOT VERIFIED")
