import getpass
import http.cookiejar
import json
import urllib.error
import urllib.request

base = "http://127.0.0.1:5011"

jar = http.cookiejar.CookieJar()
client = urllib.request.build_opener(
    urllib.request.HTTPCookieProcessor(jar)
)

def call(path, payload=None):
    data = json.dumps(payload).encode() if payload else None
    req = urllib.request.Request(
        base + path,
        data=data,
        headers={"Content-Type": "application/json"} if data else {},
        method="POST" if data else "GET"
    )
    try:
        with client.open(req, timeout=30) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)

username = input("Username CoreAnalytics: ").strip()
password = getpass.getpass("Password CoreAnalytics: ")

try:
    login_status, login = call(
        "/api/auth/login",
        {"username": username, "password": password}
    )
finally:
    del password

if login_status != 200 or not login.get("success"):
    print("LOGIN: NOT VERIFIED", login_status, login.get("code"))
    raise SystemExit(1)

session_status, session = call("/api/auth/session")

def check_access(label, response):
    access = response.get("access")
    if not isinstance(access, dict):
        print(f"{label}: FAIL (access missing)")
        return False

    groups = access.get("groups")
    menus = access.get("menus")

    valid = isinstance(groups, list) and isinstance(menus, list)

    print(f"{label} ACCESS CONTRACT:", "PASS" if valid else "FAIL")

    if valid:
        print(f"{label} GROUP COUNT:", len(groups))
        print(f"{label} MENU COUNT:", len(menus))
        print(
            f"{label} ROUTE KEYS PRESENT:",
            all(isinstance(m, dict) and "route_key" in m for m in menus)
        )

    return valid

print("LOGIN HTTP:", login_status)
print("SESSION HTTP:", session_status)

login_ok = check_access("LOGIN", login)
session_ok = check_access("SESSION", session)

if session_status == 200 and login_ok and session_ok:
    print("PHASE 3E HTTP ACCESS: PASS")
else:
    print("PHASE 3E HTTP ACCESS: NOT VERIFIED")
