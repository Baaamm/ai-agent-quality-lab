#!/usr/bin/env bash
# Creates the Secret of the LLM gateway with random values. Nothing secret is kept in Git.
# GROQ_API_KEY is your own Groq key. It stays in the cluster and only the gateway reads it.
set -euo pipefail
: "${GROQ_API_KEY:?set GROQ_API_KEY first}"

namespace=travelbot-gateway
secret=travelbot-gateway

random_hex() {
  openssl rand -hex 24
}

kubectl create namespace "$namespace" --dry-run=client -o yaml | kubectl apply -f -
if kubectl -n "$namespace" get secret "$secret" >/dev/null 2>&1; then
  echo "secret exists"
  exit 0
fi

postgres_password="$(random_hex)"
# The values go in through standard input, so they never show up in a process list.
kubectl -n "$namespace" create secret generic "$secret" --from-env-file=/dev/stdin <<VALUES
masterKey=sk-$(random_hex)
saltKey=sk-$(random_hex)
groqApiKey=${GROQ_API_KEY}
redisPassword=$(random_hex)
postgresPassword=${postgres_password}
databaseUrl=postgresql://litellm:${postgres_password}@postgres.${namespace}.svc:5432/litellm
VALUES
