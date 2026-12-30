#!/usr/bin/env bash
# Fails unless this repository's image workflow signed the image, and its SBOM, on the given tag.
# Usage: verify-image.sh <repository@digest> <tag>. Needs cosign and GITHUB_REPOSITORY.
set -euo pipefail
image="$1"
tag="$2"
signer=(
  --certificate-identity "https://github.com/${GITHUB_REPOSITORY}/.github/workflows/image.yml@refs/tags/${tag}"
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
)
cosign verify "${signer[@]}" "$image" >/dev/null
cosign verify-attestation --type spdxjson "${signer[@]}" "$image" >/dev/null
echo "verified: ${image} (signature and SBOM, image.yml on ${tag})"
