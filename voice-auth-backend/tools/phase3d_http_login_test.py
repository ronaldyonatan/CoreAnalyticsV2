import getpass
import json
import urllib.request
import urllib.error
import http.cookiejar

BASE = "http://127.0.0.1:5011"

cookies = http.cookiejar.CookieJar()
client = urllib.request.build_opener(
    urllib.request.HTTPCookieProcessor(cookies)
)

username = input("Username CoreAnalytics: ").strip()
password = getpass.getpass("Password CoreAnalytics: ")

payload = json.dumps({
    "username": username,
    "password": password
}).encode("utf-8")

del password

def call(request):
    try:
        with client.open(request, timeout=30) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as exc:
        return exc.code, json.load(exc)

status, result = call(urllib.request.Request(
    BASE + "/api/auth/login",
    data=payload,
    headers={"Content-Type": "application/json"},
    method="POST"
))

del payload

print("\nLOGIN HTTP:", status)
print("LOGIN CODE:", result.get("code"))
print("LOGIN SUCCESS:", result.get("success"))

if status == 200 and result.get("success"):
    print("LOGIN: PASS")

    session_status, session_result = call(
        urllib.request.Request(
            BASE + "/api/auth/session"
        )
    )

    print("SESSION HTTP:", session_status)
    print("SESSION CODE:", session_result.get("code"))
    print("SESSION SUCCESS:", session_result.get("success"))

    pg_cookie = any(
        c.value.startswith("pg.")
        for c in cookies
    )

    print("PG SESSION COOKIE:", pg_cookie)
else:
    print("LOGIN: NOT VERIFIED")
    print("Tidak melakukan percobaan login ulang.")
