#!/usr/bin/env bash
# Merge every draft release tagged $1 into one. The Windows and macOS builds each look for the
# draft before uploading, but GitHub's release list can lag a freshly created draft, so a build
# sometimes starts its own. Keeps the draft with the most files, copies over any file it lacks,
# then deletes the extra drafts. Published releases are never touched.
# Needs GH_TOKEN (contents: write) and GITHUB_REPOSITORY.
set -euo pipefail
tag="$1"
repo="${GITHUB_REPOSITORY:?}"
uploads="${GITHUB_UPLOADS_URL:-https://uploads.github.com}"

mapfile -t ids < <(gh api "repos/$repo/releases?per_page=100" \
  --jq "[.[] | select(.tag_name == \"$tag\" and .draft)] | sort_by([-(.assets | length), .created_at]) | .[].id")
if [ "${#ids[@]}" -eq 0 ]; then
  echo "::error::No draft release tagged $tag."
  exit 1
fi
keep="${ids[0]}"
echo "Keeping draft $keep for $tag; ${#ids[@]} draft(s) found."

work="$(mktemp -d)"
for other in "${ids[@]:1}"; do
  have="$(gh api "repos/$repo/releases/$keep/assets?per_page=100" --jq '.[].name')"
  while IFS=$'\t' read -r asset_id name; do
    [ -n "$asset_id" ] || continue
    if grep -qxF "$name" <<<"$have"; then
      echo "  $name already in $keep"
      continue
    fi
    echo "  moving $name from $other"
    gh api -H "Accept: application/octet-stream" "repos/$repo/releases/assets/$asset_id" >"$work/asset"
    encoded="$(printf %s "$name" | jq -sRr @uri)"
    curl --fail --silent --show-error -X POST \
      -H "Authorization: Bearer $GH_TOKEN" -H "Content-Type: application/octet-stream" \
      --data-binary @"$work/asset" "$uploads/repos/$repo/releases/$keep/assets?name=$encoded" >/dev/null
  done < <(gh api "repos/$repo/releases/$other/assets?per_page=100" --jq '.[] | "\(.id)\t\(.name)"')
  echo "  deleting extra draft $other"
  gh api -X DELETE "repos/$repo/releases/$other" >/dev/null
done
rm -rf "$work"

echo "Draft $keep now has:"
gh api "repos/$repo/releases/$keep/assets?per_page=100" --jq '.[].name' | sed 's/^/  /'
