#!/usr/bin/env bash
set -euo pipefail

assets=$1
tag=$GITHUB_REF_NAME
repo=$GITHUB_REPOSITORY
archive="$assets/$RELEASE_ARCHIVE"
checksums="$assets/SHA256SUMS.txt"
notes="$assets/release-notes.md"

[[ $(git ls-remote origin "refs/tags/$tag^{}" | cut -f1) == "$RELEASE_COMMIT" ]]
[[ $(sha256sum "$archive" | cut -d' ' -f1) == "$RELEASE_CHECKSUM" ]]
[[ $(cat "$checksums") == "$RELEASE_CHECKSUM  $RELEASE_ARCHIVE" ]]

case "$RELEASE_CHANNEL" in
  stable)
    preview=false
    latest=true
    gh api "repos/$repo/actions/runs/$GITHUB_RUN_ID/approvals" |
      jq -e --arg expected "$RELEASE_APPROVAL" 'any(.[]; .state == "approved" and .comment == $expected and
        any(.environments[]; .name == "alcor-stable-release"))' >/dev/null || {
        echo 'No desktop approval matching the DSH host and exact package SHA-256.' >&2
        exit 1
      }
    current=$(gh api "repos/$repo/releases/latest" --jq .tag_name)
    if [[ "$current" != "$tag" ]]; then
      node --input-type=module -e 'import { followsStable } from "./scripts/product/check-release.mjs";
        if (!followsStable(process.argv[1], process.argv[2])) throw new Error("Stable Tag must advance GitHub Latest")' "$tag" "$current"
    fi
    ;;
  preview)
    preview=true
    latest=false
    ;;
  *) exit 1 ;;
esac

if ! release=$(gh release view "$tag" -R "$repo" --json name,body,isDraft,isPrerelease,assets 2>/dev/null); then
  gh release create "$tag" --repo "$repo" --verify-tag --draft --prerelease="$preview" --latest=false \
    --title "$RELEASE_TITLE" --notes-file "$notes"
  release=$(gh release view "$tag" -R "$repo" --json name,body,isDraft,isPrerelease,assets)
fi

# Match this run's notes before touching any existing release.
jq -e --arg title "$RELEASE_TITLE" --arg body "$(cat "$notes")" --argjson preview "$preview" '
  .isPrerelease == $preview and .name == $title and (.body | rtrimstr("\n")) == $body
' <<< "$release" >/dev/null

draft=$(jq -r .isDraft <<< "$release")
if [[ "$draft" == true ]]; then
  for asset in "$archive" "$checksums"; do
    name=${asset##*/}
    if ! jq -e --arg name "$name" 'any(.assets[]; .name == $name)' <<< "$release" >/dev/null; then
      gh release upload "$tag" "$asset" --repo "$repo"
    fi
  done
fi

archive_digest="sha256:$RELEASE_CHECKSUM"
checksums_digest="sha256:$(sha256sum "$checksums" | cut -d' ' -f1)"
gh release view "$tag" -R "$repo" --json isDraft,assets |
  jq -e --arg name "$RELEASE_ARCHIVE" --arg archive "$archive_digest" --arg checksums "$checksums_digest" '
    (.assets | length == 2) and
    any(.assets[]; .name == $name and .state == "uploaded" and .digest == $archive) and
    any(.assets[]; .name == "SHA256SUMS.txt" and .state == "uploaded" and .digest == $checksums)
  ' >/dev/null
[[ $(git ls-remote origin "refs/tags/$tag^{}" | cut -f1) == "$RELEASE_COMMIT" ]]
if [[ "$draft" == true ]]; then
  gh release edit "$tag" --repo "$repo" --draft=false --prerelease="$preview" --latest="$latest"
fi
gh api "repos/$repo/releases/tags/$tag" |
  jq -e --argjson preview "$preview" '.draft == false and .prerelease == $preview' >/dev/null
if [[ "$latest" == true ]]; then
  [[ $(gh api "repos/$repo/releases/latest" --jq .tag_name) == "$tag" ]]
fi
