#!/usr/bin/env bash
# Adds one result file to the branch "results" and rebuilds its table. Creates the branch on first use.
set -euo pipefail
result="$(realpath "$1")"
work="$(mktemp -d)"
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
if git ls-remote --exit-code origin results >/dev/null 2>&1; then
  git fetch --depth=1 origin results
  git worktree add -B results "$work/tree" FETCH_HEAD
else
  git worktree add --detach "$work/tree"
  git -C "$work/tree" checkout --orphan results
  git -C "$work/tree" rm -rfq --ignore-unmatch .
fi
cd "$work/tree"
mkdir -p runs
cp "$result" "runs/$(jq -r '.date[0:19] | gsub(":"; "-")' "$result")-$(jq -r '.run // "local"' "$result").json"
{
  echo "# Simulation results"
  echo
  echo "| Date | Commit | Classifier | Questions | Not understood | Alarm | Proposal accepted |"
  echo "| --- | --- | --- | --- | --- | --- | --- |"
  for file in $(ls runs/*.json | sort -r); do
    jq -r '"| \(.date[0:16] | sub("T"; " ")) | \((.commit // "")[0:7]) | \(.classifier) | \(.read) | \(.notUnderstood * 1000 | round / 10) % | \(if .alarm then "yes" else "no" end) | \(if .accepted then "yes" else "no" end) |"' "$file"
  done
} > README.md
git add runs README.md
git commit -qm "chore(results): simulation run $(jq -r '.run // "local"' "$result")"
git push origin results
