#!/usr/bin/env bash
# Tests the LLM gateway in a cluster where the travelbot chart runs with deploy/ci/gateway-test/values.yaml.
# The model provider is a fake server that counts its calls, so every promise of the gateway can be checked:
#   1. the bot reaches the provider through the gateway
#   2. an identical request is answered from the cache and does not reach the provider again
#   3. when the primary model fails, the backup model answers
#   4. a virtual key with a request limit is limited
#   5. a pod without the bot's label cannot reach the gateway, neither on the API port nor on the metrics port
#   6. a request fails when the primary and the backup model both fail
#   7. the metrics port exports the counters that the alert rules use
#   8. Prometheus finds the gateway through its pod annotations and scrapes it
#   9. Kyverno refuses a pod with a foreign image in the gateway namespace
# Needs: kubectl, curl, jq, and Kyverno and Prometheus in the cluster.
# The workflow .github/workflows/travelbot-gateway.yml sets all of that up and runs this script.
set -euo pipefail

gateway_namespace=travelbot-gateway
bot_namespace=ai-agent-quality-lab
fake_namespace=fake-llm
monitoring_namespace=monitoring
model="qwen/qwen3.8-27b"
gateway_url="http://localhost:14000"
bot_url="http://localhost:18080"
fake_url="http://localhost:18090"
metrics_url="http://localhost:14001"
prometheus_url="http://localhost:19090"
fixtures="$(dirname "$0")/../ci/gateway-test"
failures=0
port_forward_pids=()

stop_port_forwards() {
  for pid in "${port_forward_pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
}
trap stop_port_forwards EXIT

forward() {
  local namespace="$1" service="$2" local_port="$3" remote_port="$4"
  kubectl -n "$namespace" port-forward "svc/${service}" "${local_port}:${remote_port}" >/dev/null &
  port_forward_pids+=("$!")
}

wait_for_url() {
  local url="$1"
  for _ in $(seq 1 30); do
    if curl -fs "$url" >/dev/null; then
      return 0
    fi
    sleep 1
  done
  echo "not reachable: $url" >&2
  return 1
}

check() {
  local description="$1" condition="$2"
  if [ "$condition" = "true" ]; then
    echo "PASS  ${description}"
  else
    echo "FAIL  ${description}"
    failures=$((failures + 1))
  fi
}

secret_value() {
  local namespace="$1" name="$2" key="$3"
  kubectl -n "$namespace" get secret "$name" -o jsonpath="{.data.${key}}" | base64 -d
}

# The key goes in through standard input, so it does not show up in a process list.
authed_curl() {
  local key="$1"
  shift
  printf 'header = "Authorization: Bearer %s"\n' "$key" | curl -sS -K - "$@"
}

unique_text() {
  echo "$1 $(openssl rand -hex 6)"
}

chat_body() {
  jq -n --arg model "$model" --arg content "$1" \
    '{model: $model, temperature: 0, messages: [{role: "user", content: $content}]}'
}

# Prints the HTTP status of one chat request to the gateway.
gateway_chat_status() {
  local key="$1" content="$2"
  authed_curl "$key" -o /dev/null -w '%{http_code}' -H "Content-Type: application/json" \
    -d "$(chat_body "$content")" "${gateway_url}/v1/chat/completions"
}

fake_calls() {
  curl -s "${fake_url}/stats" | jq ".calls[\"$1\"]"
}

fake_control() {
  curl -s -X POST "${fake_url}/control" -d "$1" >/dev/null
}

test_bot_reaches_provider() {
  local before after status
  before="$(fake_calls fake-primary)"
  status="$(curl -s -o /dev/null -w '%{http_code}' -H "Content-Type: application/json" \
    -d '{"message": "I would like a beach holiday for two people"}' "${bot_url}/chat")"
  after="$(fake_calls fake-primary)"
  check "the bot answers a chat message" "$([ "$status" = 200 ] && echo true || echo false)"
  check "the bot's model call went through the gateway to the provider" \
    "$([ "$after" -gt "$before" ] && echo true || echo false)"
}

test_cache() {
  local key="$1" content before after_first after_second
  content="$(unique_text "cache test")"
  before="$(fake_calls fake-primary)"
  gateway_chat_status "$key" "$content" >/dev/null
  after_first="$(fake_calls fake-primary)"
  gateway_chat_status "$key" "$content" >/dev/null
  after_second="$(fake_calls fake-primary)"
  check "the first request reaches the provider" "$([ "$after_first" -gt "$before" ] && echo true || echo false)"
  check "the identical second request is answered from the cache" \
    "$([ "$after_second" -eq "$after_first" ] && echo true || echo false)"
}

test_fallback() {
  local key="$1" status backup_before backup_after
  fake_control '{"failPrimary": true}'
  backup_before="$(fake_calls fake-backup)"
  status="$(gateway_chat_status "$key" "$(unique_text "fallback test")")"
  backup_after="$(fake_calls fake-backup)"
  fake_control '{"failPrimary": false}'
  check "a request still succeeds while the primary model fails" "$([ "$status" = 200 ] && echo true || echo false)"
  check "the backup model answered it" "$([ "$backup_after" -gt "$backup_before" ] && echo true || echo false)"
}

create_limited_key() {
  local master_key="$1"
  authed_curl "$master_key" -H "Content-Type: application/json" \
    -d '{"key_alias": "limit-test", "rpm_limit": 1, "duration": "1h"}' "${gateway_url}/key/generate" |
    jq -r .key
}

test_key_limit() {
  local limited_key first second
  limited_key="$(create_limited_key "$(secret_value "$gateway_namespace" travelbot-gateway masterKey)")"
  first="$(gateway_chat_status "$limited_key" "$(unique_text "limit test one")")"
  second="$(gateway_chat_status "$limited_key" "$(unique_text "limit test two")")"
  check "a key with a limit of one request a minute may make one request" "$([ "$first" = 200 ] && echo true || echo false)"
  check "its second request in the same minute is refused with 429" "$([ "$second" = 429 ] && echo true || echo false)"
}

test_network_rule() {
  local phase
  kubectl -n "$bot_namespace" delete pod gateway-client-blocked --ignore-not-found >/dev/null
  kubectl apply -f "${fixtures}/client-blocked.yaml" >/dev/null
  kubectl -n "$bot_namespace" wait pod/gateway-client-blocked \
    --for=jsonpath='{.status.phase}'=Failed --timeout=90s >/dev/null || true
  phase="$(kubectl -n "$bot_namespace" get pod gateway-client-blocked -o jsonpath='{.status.phase}')"
  kubectl -n "$bot_namespace" delete pod gateway-client-blocked --ignore-not-found >/dev/null
  check "a pod without the bot's label cannot reach the gateway, on the API port or the metrics port" \
    "$([ "$phase" = Failed ] && echo true || echo false)"
}

test_both_models_failing() {
  local key="$1" status
  fake_control '{"failPrimary": true, "failBackup": true}'
  status="$(gateway_chat_status "$key" "$(unique_text "both models fail")")"
  fake_control '{"failPrimary": false, "failBackup": false}'
  check "a request fails when the primary and the backup model both fail" \
    "$([ "$status" != 200 ] && echo true || echo false)"
}

# Polls a command until it prints "true". Prints "true" or "false" after at most the given number of seconds.
wait_until() {
  local seconds="$1"
  shift
  for _ in $(seq 1 "$seconds"); do
    if [ "$("$@")" = "true" ]; then
      echo true
      return 0
    fi
    sleep 1
  done
  echo false
}

metric_exported() {
  curl -fs "${metrics_url}/metrics/" | grep "^$1[{ ]" >/dev/null && echo true || echo false
}

test_metrics_exported() {
  local metric
  for metric in litellm_proxy_total_requests_metric_total \
    litellm_proxy_failed_requests_metric_total \
    litellm_deployment_successful_fallbacks_total \
    litellm_deployment_failed_fallbacks_total \
    litellm_request_total_latency_metric_bucket; do
    check "the metrics port exports ${metric}" "$(wait_until 30 metric_exported "$metric")"
  done
}

prometheus_scrapes_gateway() {
  curl -fs -G "${prometheus_url}/api/v1/query" --data-urlencode 'query=up{namespace="travelbot-gateway"}' |
    jq -r '[.data.result[] | select(.value[1] == "1")] | length > 0'
}

test_prometheus_scrapes() {
  # The Prometheus chart scrapes once a minute, and the first scrape waits for service discovery.
  check "Prometheus scrapes the gateway through its pod annotations" "$(wait_until 240 prometheus_scrapes_gateway)"
}

test_kyverno_refuses_foreign_image() {
  local output
  if output="$(kubectl apply -f "${fixtures}/bad-pod.yaml" 2>&1)"; then
    kubectl -n "$gateway_namespace" delete pod gateway-bad-pod --ignore-not-found >/dev/null
    check "Kyverno refuses a pod with a foreign image in the gateway namespace" false
    return
  fi
  check "Kyverno refuses a pod with a foreign image in the gateway namespace" \
    "$([[ "$output" == *yverno* ]] && echo true || echo false)"
}

forward "$gateway_namespace" litellm 14000 4000
forward "$bot_namespace" travelbot 18080 8080
forward "$fake_namespace" fake-llm 18090 8080
forward "$gateway_namespace" litellm 14001 4001
forward "$monitoring_namespace" prometheus-server 19090 80
wait_for_url "${gateway_url}/health/readiness"
wait_for_url "${bot_url}/health"
wait_for_url "${fake_url}/stats"
fake_control '{"failPrimary": false, "failBackup": false, "reset": true}'

bot_key="$(secret_value "$bot_namespace" travelbot-llm apiKey)"
test_bot_reaches_provider
test_cache "$bot_key"
test_fallback "$bot_key"
test_key_limit
test_network_rule
test_both_models_failing "$bot_key"
test_metrics_exported
test_prometheus_scrapes
test_kyverno_refuses_foreign_image

if [ "$failures" -gt 0 ]; then
  echo "${failures} check(s) failed"
  exit 1
fi
echo "all checks passed"
