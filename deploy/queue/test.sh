#!/usr/bin/env bash
# Tests the queue mode of the travel bot in a cluster where the chart runs with
# deploy/helm/travelbot/queue.yaml, KEDA, VictoriaLogs and Fluent Bit:
#   1. without messages no worker runs
#   2. the first message starts a worker and gets its answer
#   3. a new worker pod continues the same session, so a booking survives the pod
#   4. many messages at the same time are all answered
#   5. the workers go back to zero
#   6. the logs of the API, the workers, the queue and KEDA can be searched in VictoriaLogs
# With LLM_GATEWAY=true (gateway on, fake model provider) it also checks:
#   7. the workers get their answers from the model through the LiteLLM gateway, not from the keyword rules
#   8. the gateway's logs are in VictoriaLogs
#   9. KEDA counts waiting and running messages together: 8 of each need 4 workers, not 2
# Needs: kubectl, curl, jq. The workflow .github/workflows/travelbot-queue.yml sets everything up.
set -euo pipefail

bot_namespace=ai-agent-quality-lab
bot_url="http://localhost:18080"
logs_url="http://localhost:19428"
fake_url="http://localhost:18090"
llm_gateway="${LLM_GATEWAY:-false}"
failures=0
port_forward_pids=()
answers="$(mktemp -d)"

cleanup() {
  for pid in "${port_forward_pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  rm -rf "$answers"
}
trap cleanup EXIT

forward() {
  local namespace="$1" service="$2" local_port="$3" remote_port="$4"
  kubectl -n "$namespace" port-forward "svc/${service}" "${local_port}:${remote_port}" >/dev/null &
  port_forward_pids+=("$!")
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

# Polls a command until it prints "true". Prints "true" or "false" after at most the given number of seconds.
wait_until() {
  local seconds="$1"
  shift
  local end=$((SECONDS + seconds))
  while [ "$SECONDS" -lt "$end" ]; do
    if [ "$("$@")" = "true" ]; then
      echo true
      return 0
    fi
    sleep 2
  done
  echo false
}

worker_replicas() {
  kubectl -n "$bot_namespace" get deployment travelbot-worker -o jsonpath='{.spec.replicas}'
}

# Also waits for the last pod to end: a pod that is still stopping can take a message.
no_workers() {
  local pods
  pods="$(kubectl -n "$bot_namespace" get pods -l app.kubernetes.io/name=travelbot-worker -o name)"
  [ "$(worker_replicas)" = 0 ] && [ -z "$pods" ] && echo true || echo false
}

chat() {
  local session="$1" message="$2"
  curl -s --max-time 90 -H "Content-Type: application/json" \
    -d "$(jq -n --arg s "$session" --arg m "$message" '{sessionId: $s, message: $m}')" "${bot_url}/chat"
}

answer_matches() {
  jq -e "$2" <<<"$1" >/dev/null 2>&1 && echo true || echo false
}

log_found() {
  curl -fs "${logs_url}/select/logsql/query" --data-urlencode "query=$1" --data-urlencode 'limit=1' |
    grep -q . && echo true || echo false
}

test_many_messages() {
  local answered=0 number
  for number in $(seq 1 20); do
    chat "$(cat /proc/sys/kernel/random/uuid)" "search a trip by the sea" >"${answers}/${number}" &
  done
  # Waits for the requests only, not for the port-forwards.
  for number in $(jobs -p); do
    [[ " ${port_forward_pids[*]} " == *" ${number} "* ]] || wait "$number" || true
  done
  for number in $(seq 1 20); do
    if [ "$(answer_matches "$(cat "${answers}/${number}")" '.reply | length > 0')" = true ]; then
      answered=$((answered + 1))
    fi
  done
  check "20 messages at the same time are all answered (${answered})" "$([ "$answered" = 20 ] && echo true || echo false)"
}

test_gateway() {
  local calls
  calls="$(curl -fs "${fake_url}/stats" | jq '.calls["fake-primary"]')"
  check "the model calls went through the gateway to the provider (${calls})" \
    "$([ "$calls" -gt 0 ] && echo true || echo false)"
  check "no worker fell back to the keyword rules" \
    "$([ "$(log_found '"failed, using rules"')" = false ] && echo true || echo false)"
  check "the gateway's log is in VictoriaLogs" "$(wait_until 60 log_found 'kubernetes.container_name:"litellm"')"
}

set_minimum_workers() {
  kubectl -n "$bot_namespace" patch scaledobject travelbot-worker --type merge \
    -p "{\"spec\":{\"minReplicaCount\":$1}}" >/dev/null
}

two_workers_ready() {
  [ "$(kubectl -n "$bot_namespace" get deployment travelbot-worker -o jsonpath='{.status.readyReplicas}')" = 2 ] &&
    echo true || echo false
}

four_workers_wanted() {
  [ "$(worker_replicas)" -ge 4 ] && echo true || echo false
}

# Each message is different, so the gateway cannot answer it from its cache.
send_slow_messages() {
  local number
  for number in $(seq 1 "$1"); do
    chat "$(cat /proc/sys/kernel/random/uuid)" "search a trip by the sea, request ${RANDOM}${number}" >/dev/null &
  done
}

# Two workers take 4 messages each. With 8 more waiting there are 16, which is 4 workers' work.
test_scaling_under_load() {
  set_minimum_workers 2
  check "two workers are ready" "$(wait_until 120 two_workers_ready)"
  curl -fs -X POST "${fake_url}/control" -d '{"delayMs": 25000}' >/dev/null
  send_slow_messages 8
  sleep 3
  send_slow_messages 8
  check "8 running and 8 waiting messages start 4 workers" "$(wait_until 40 four_workers_wanted)"
  curl -fs -X POST "${fake_url}/control" -d '{"delayMs": 0}' >/dev/null
  set_minimum_workers 0
}

forward "$bot_namespace" travelbot 18080 8080
forward logging victoria-logs-victoria-logs-single-server 19428 9428
curl -fs --retry 30 --retry-delay 1 --retry-all-errors "${bot_url}/health" >/dev/null
if [ "$llm_gateway" = true ]; then
  forward fake-llm fake-llm 18090 8080
  curl -fs --retry 30 --retry-delay 1 --retry-all-errors "${fake_url}/stats" >/dev/null
fi

check "without messages no worker runs" "$(wait_until 240 no_workers)"

session="$(cat /proc/sys/kernel/random/uuid)"
proposal="$(chat "$session" "Book R5 for 1 person")"
check "the first message starts a worker and is answered" \
  "$(answer_matches "$proposal" '.waitingForConfirmation == true')"
check "KEDA scaled the workers up" "$([ "$(worker_replicas)" -ge 1 ] && echo true || echo false)"
check "the worker's log of this session is in VictoriaLogs" \
  "$(wait_until 90 log_found "sessionId:\"${session}\" AND msg:\"turn done\"")"

kubectl -n "$bot_namespace" delete pod -l app.kubernetes.io/name=travelbot-worker --wait --timeout=90s >/dev/null
booked="$(chat "$session" "yes")"
check "a new pod continues the session and books" "$(answer_matches "$booked" '.path == ["confirm", "book"]')"

test_many_messages
check "the workers go back to zero" "$(wait_until 240 no_workers)"

check "the API's log is in VictoriaLogs" "$(wait_until 60 log_found "sessionId:\"${session}\" AND msg:\"request done\"")"
check "the queue's log is in VictoriaLogs" "$(wait_until 60 log_found 'kubernetes.container_name:"valkey"')"
check "KEDA's log is in VictoriaLogs" "$(wait_until 60 log_found 'kubernetes.namespace_name:"keda"')"
check "the logs do not contain message texts" \
  "$([ "$(log_found '"Book R5 for 1 person"')" = false ] && echo true || echo false)"
if [ "$llm_gateway" = true ]; then
  test_gateway
  test_scaling_under_load
fi

if [ "$failures" -gt 0 ]; then
  echo "${failures} check(s) failed"
  exit 1
fi
echo "all checks passed"
