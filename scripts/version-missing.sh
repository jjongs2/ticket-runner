#!/usr/bin/env bash
# What the version package.json names is missing, as the version tag workflow
# reads it, written to $GITHUB_OUTPUT: `tag`, the version's tag name, and each
# of `missing-tag`, `missing-npm` and `missing-release` as `true` or `false`.
#
# A version is three things, the tag, the same version on npm and its GitHub
# Release, and the workflow makes whichever is missing, in that order. Both of
# its jobs run this: the first to decide whether anything is cut at all, and the
# job that cuts to gate each of its steps on its own reading, so re-running it
# after a failure reads again what is still missing.
#
# A lookup that failed reads as missing rather than as present: the worst a
# network blip costs is an approval that turns out to cut nothing, or a red job
# the next push heals, because `npm publish` refuses a version npm already has
# and `gh release create` a GitHub Release that is already there.
#
# Needs every tag fetched and GH_TOKEN set.
set -euo pipefail

name="$(node -p "require('./package.json').name")"
version="$(node -p "require('./package.json').version")"
tag="v$version"
echo "tag=$tag" >> "$GITHUB_OUTPUT"
missing() { echo "missing-$1=$2" >> "$GITHUB_OUTPUT"; }

if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  missing tag false
else
  echo "$tag does not exist; this push cuts it."
  missing tag true
fi

# `npm view` prints nothing for a version the package does not have, and fails
# for a package npm has never heard of.
if [ "$(npm view "$name@$version" version 2>/dev/null || true)" = "$version" ]; then
  missing npm false
else
  echo "npm has no $name@$version; this push publishes it."
  missing npm true
fi

if gh release view "$tag" >/dev/null 2>&1; then
  missing release false
else
  echo "$tag has no GitHub Release; this push publishes it."
  missing release true
fi
