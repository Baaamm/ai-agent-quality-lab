#!/usr/bin/env bash
# Creates the Secrets of the tracing stack with random values. Nothing secret is kept in Git.
# LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are the project keys the bot sends traces with.
set -euo pipefail
: "${LANGFUSE_PUBLIC_KEY:?}" "${LANGFUSE_SECRET_KEY:?}"
kubectl create namespace observability --dry-run=client -o yaml | kubectl apply -f -
if kubectl -n observability get secret tracing >/dev/null 2>&1; then echo "secret exists"; exit 0; fi
pg="$(openssl rand -hex 16)"
s3="$(openssl rand -hex 16)"
kubectl -n observability create secret generic tracing \
  --from-literal=POSTGRES_PASSWORD="$pg" \
  --from-literal=DATABASE_URL="postgresql://postgres:$pg@langfuse-postgres:5432/postgres" \
  --from-literal=CLICKHOUSE_PASSWORD="$(openssl rand -hex 16)" \
  --from-literal=REDIS_AUTH="$(openssl rand -hex 16)" \
  --from-literal=SALT="$(openssl rand -hex 16)" \
  --from-literal=NEXTAUTH_SECRET="$(openssl rand -hex 32)" \
  --from-literal=ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  --from-literal=LANGFUSE_INIT_USER_PASSWORD="$(openssl rand -hex 16)" \
  --from-literal=LANGFUSE_INIT_PROJECT_PUBLIC_KEY="$LANGFUSE_PUBLIC_KEY" \
  --from-literal=LANGFUSE_INIT_PROJECT_SECRET_KEY="$LANGFUSE_SECRET_KEY" \
  --from-literal=S3_ACCESS_KEY=langfuse \
  --from-literal=S3_SECRET_KEY="$s3" \
  --from-literal=s3.json="{\"identities\":[{\"name\":\"langfuse\",\"credentials\":[{\"accessKey\":\"langfuse\",\"secretKey\":\"$s3\"}],\"actions\":[\"Admin\",\"Read\",\"Write\",\"List\",\"Tagging\"]}]}"
