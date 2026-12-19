# Run inside an isolated dashboard container. No host ports or application backend.
root=/usr/share/nginx/html
test "$(cat "$root/coreanalytics-version.txt")" = 1.3.4
grep -q 'id="root"' "$root/index.html"
nginx -t -q
# The isolated HTTP test deliberately has no upstream DNS or API.
nginx 2>/tmp/briefing-nginx.log || { cat /tmp/briefing-nginx.log >&2; exit 1; }
for key in idx lasik; do
  wget -q -O /tmp/"$key".json http://127.0.0.1/briefing-data/"$key".json
  cmp /tmp/"$key".json /srv/briefing/"$key".json
done
if wget -q -O - http://127.0.0.1/briefing-data/private 2>/dev/null; then exit 1; fi
wget -q -O /tmp/index.html http://127.0.0.1/
cmp /tmp/index.html "$root/index.html"
for file in "$root"/assets/App-*.js "$root"/assets/App-*.css; do
  wget -q -O /tmp/asset http://127.0.0.1/assets/"${file##*/}"
  cmp /tmp/asset "$file"
done
