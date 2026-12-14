#!/usr/bin/env bash
# Push only the three tested amd64 application images. Print a lockfile on stdout.
set -euo pipefail
harbor=172.16.20.178/coreanalytics
publish_image() {
  local repo=$1 local_name=$2 id tag image current
  id=$(docker image inspect --format '{{.Id}}' "coreanalytics-131-$local_name:candidate")
  [[ $id =~ ^sha256:[0-9a-f]{64}$ ]]
  [[ $(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$id") == linux/amd64 ]]
  tag=v1.3.1-${id:7:12}
  image=$harbor/$repo:$tag
  if current=$(docker manifest inspect "$image" 2>&1); then
    [[ $(python3 -c 'import json,sys; print(json.load(sys.stdin)["config"]["digest"])' <<<"$current") == "$id" ]] || exit 1
  else
    case "$current" in
      *"no such manifest"*|*"manifest unknown"*|*"MANIFEST_UNKNOWN"*|"unknown: artifact coreanalytics/$repo:$tag not found") ;;
      *) echo "Tidak dapat memeriksa tag Harbor $image" >&2; exit 1;;
    esac
    docker tag "$id" "$image"
    docker push "$image" >&2
  fi
  docker pull --platform linux/amd64 "$image" >&2
  [[ $(docker image inspect --format '{{.Id}}' "$image") == "$id" ]]
  echo "$repo $tag $id"
}
publish_image studio-worker auth
publish_image voice-dashboard web
publish_image parquet-reader reader
