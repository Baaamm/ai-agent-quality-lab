#!/usr/bin/env bash
# Creates a virtual key for the travel bot at the running gateway and stores it as the Secret the bot reads.
# The key has a request limit and ends after 90 days. The bot never sees the Groq key.
# Run it again to replace the key. The old key stays valid until it ends or you delete it at the gateway.
set -euo pipefail

gateway_namespace=travelbot-gateway
bot_namespace=ai-agent-quality-lab
local_port=4000
gateway_url="http://localhost:${local_port}"

master_key="$(kubectl -n "$gateway_namespace" get secret travelbot-gateway -o jsonpath='{.data.masterKey}' | base64 -d)"

kubectl -n "$gateway_namespace" port-forward svc/litellm "${local_port}:4000" >/dev/null &
port_forward_pid=$!
trap 'kill "$port_forward_pid"' EXIT

wait_until_ready() {
  for _ in $(seq 1 30); do
    if curl -fs "${gateway_url}/health/readiness" >/dev/null; then
      return 0
    fi
    sleep 2
  done
  echo "the gateway did not become ready" >&2
  return 1
}

create_key() {
  # The master key goes in through standard input, so it does not show up in a process list.
  printf 'header = "Authorization: Bearer %s"\n' "$master_key" |
    curl -fsS -K - "${gateway_url}/key/generate" \
      -H "Content-Type: application/json" \
      -d '{"key_alias": "travelbot", "rpm_limit": 60, "duration": "90d"}' |
    jq -r .key
}

wait_until_ready
bot_key="$(create_key)"
printf '%s' "$bot_key" |
  kubectl -n "$bot_namespace" create secret generic travelbot-llm --from-file=apiKey=/dev/stdin \
    --dry-run=client -o yaml |
  kubectl apply -f -
# In queue mode the workers run the bot and read the key, else the API does.
bot_deployment=travelbot
if kubectl -n "$bot_namespace" get deployment travelbot-worker >/dev/null 2>&1; then
  bot_deployment=travelbot-worker
fi
kubectl -n "$bot_namespace" rollout restart "deployment/${bot_deployment}"
echo "the bot now uses a virtual key of the gateway"
