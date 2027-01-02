# Kubernetes deployment, security and logging

[![kubernetes](https://github.com/Baaamm/ai-agent-quality-lab/actions/workflows/k8s.yml/badge.svg?branch=main)](https://github.com/Baaamm/ai-agent-quality-lab/actions/workflows/k8s.yml)

The application runs in a Kubernetes cluster that GitHub Actions builds from code, tests and throws away again.
**You do not need a local environment.**
This folder shows the platform side of the project: infrastructure as code in modules, a Helm chart, GitOps,
admission policies with tests, network segmentation, hardened pods, signed images, logging, metrics and alerts.
There is **no cloud account and no cost**. The cluster is [kind](https://kind.sigs.k8s.io/) on a free GitHub runner,
or on a laptop if you want to look inside.

> **Status (2027-01-02):** the cluster, Cilium, Kyverno, logging, Prometheus, the network test, `helm lint` and
> `tofu test` passed on GitHub runners. So did Argo CD, which deployed the travel bot from Git. **Not run:** Falco, the
> LLM gateway with a live Groq account, and the queue mode under lasting load. [What was verified](#what-was-verified)
> lists every check.

Why things look the way they do is in [`docs/adr`](docs/adr/README.md).

## What is where

```
deploy/
  helm/
    ai-agent-quality-lab/    The application chart (values, values.schema.json, templates)
    values/          kind.yaml (local image), signed.yaml (image from ghcr.io)
  infra/             OpenTofu
    modules/         kind-cluster, helm-release (small, reusable, validated inputs)
    stacks/cluster/  stack 1: the kind cluster
    stacks/platform/ stack 2: Cilium, Kyverno, Argo CD, VictoriaLogs, Fluent Bit, Prometheus, Falco (optional)
  argocd/            Argo CD application (apply after the install)
  policies/          Kyverno ClusterPolicies and their CLI tests; supply-chain/ holds the signature policy
  observability/     Helm values for logging and metrics; alerts/ holds the Prometheus rules and their tests
  ansible/           Host hardening for Linux servers: role, playbooks, verification (own README)
  gateway/           Scripts for the LLM gateway: its Secret, a virtual key for the bot, test.sh
  docs/adr/          Architecture decision records
  tests/chainsaw/    Post-deploy tests (Chainsaw): what the cluster must look like and how it must behave
  ci/                kind config, namespace, a bad pod that must be rejected; gateway-test/ (fake provider, values)
  Makefile           Local shortcuts
.github/workflows/
  k8s.yml            lint, chart, policies, alerts, OpenTofu, kind cluster with Chainsaw tests
  ansible.yml        ansible-lint, apply the role to a fresh runner twice (idempotence), verify
  image.yml          publish, scan, sign (cosign) and SBOM
  travelbot-gateway.yml  the LLM gateway in a kind cluster with a fake provider (run by hand or on chart changes)
.yamllint.yaml  .editorconfig  .pre-commit-config.yaml
```

## The flow

```
git push -> GitHub Actions (k8s.yml)
  lint       yamllint, actionlint (with shellcheck), tflint, chainsaw lint
  chart      helm lint --strict, schema rejects the latest tag, kubeconform, kube-linter, Trivy config scan
  policies   Kyverno CLI: unit tests for each rule, then the rendered chart against all rules
  alerts     promtool: check and unit-test the alert rules
  opentofu   fmt, init and validate for both stacks, tofu test
  cluster    kind + Cilium -> Kyverno + policies -> helm install -> logging + Prometheus
             -> Chainsaw: deployed state, policy rejections, network allow and deny, logs, evaluation scores
git tag v* -> image.yml: build, Trivy scan, push, SBOM, cosign sign and attest, verify -> deploy pull request
```

In `travelbot-simulate` and locally, OpenTofu builds the cluster and installs the platform; Argo CD keeps the application equal to Git
(`prune` and `selfHeal`).

## Run it on GitHub

Each workflow creates its own cluster on a standard runner, and the cluster is gone after the job. To start one by
hand, open **Actions**, choose the workflow and press **Run workflow**. In your own copy, fork the repository and
enable Actions first.

| Workflow | What it deploys and tests | Starts |
| --- | --- | --- |
| `kubernetes` (`k8s.yml`) | the app and the travel bot with Helm, then the Chainsaw tests | push to `main`, pull request, by hand |
| `travelbot-simulate` | OpenTofu builds the cluster, Argo CD deploys the bot and the monitoring, then simulated questions run | pull request, by hand |
| `travelbot-queue` | queue mode with KEDA, with and without the LLM gateway | pull request, by hand |
| `travelbot-gateway` | the LLM gateway with a fake model provider | pull request, by hand |

Pushes and pull requests start a workflow only if they change files it covers. None of these runs needs an API key
with its default settings. Started by hand, `travelbot-simulate` also proposes its improvement as a pull request.

## What the application does in the cluster

It runs `serve --offline` (mock model, no credentials, no outbound traffic) with two replicas.
The settings the optimizer found are delivered as a ConfigMap, and a checksum annotation rolls the pods when they change.
Probes use `/health`. Logs are the Fastify JSON logs on stdout. `/metrics` exposes request counts and latency per
route and the kill switch state; Prometheus finds it through the pod annotations. The admin endpoint stays disabled
unless the optional Secret `ai-agent-quality-lab-admin` exists.

## The travel bot

The chart `helm/travelbot` runs the bot, with Postgres in its own namespace. `make travelbot-deploy` applies it
by hand, `argocd/travelbot.yaml` lets Argo CD do it. The `travelbot-simulate` workflow does the whole round on
one runner: cluster, platform with Prometheus, Argo CD, then Langfuse and Grafana from `monitoring/` (namespace
`observability`, random secrets from `monitoring/secrets.sh`), questions, alarm, proposal. Volumes live as long as
the cluster; there are no backups. The pictures are in the
[main README](../README.md#architecture).

## Queue mode

The API, a Valkey queue and workers that KEDA scales from zero. Off by default. Why:
[ADR 0009](docs/adr/0009-queue-and-workers-for-the-travel-bot.md). How it works:
[Travel bot, queue mode](../docs/travel-bot.md#queue-mode). Each step is one command, run from `deploy/`:

1. `make cluster` creates the cluster and the platform with VictoriaLogs and Fluent Bit.
2. `tofu -chdir=infra/stacks/platform apply -var enable_keda=true` adds KEDA.
3. `make image` builds the bot from your code and loads it into the cluster. To use the released image instead,
   skip this step and add `-f helm/travelbot/release.yaml` in front of `-f helm/travelbot/queue.yaml` in step 4
   (v1.7.0 or newer).
4. `TRAVELBOT_VALUES="-f helm/travelbot/queue.yaml" make travelbot-deploy` creates the secrets and rolls out.
5. `make forward-logs` opens the log search at http://localhost:9428/select/vmui. The query
   `msg:"turn done"` lists the answered messages.

The workflow `travelbot-queue` does the same on a free runner, with and without the LLM gateway, and checks it
with `queue/test.sh`. Start it by hand under Actions, **Run workflow**. Its cluster is gone after the run.

## LLM gateway

![Architecture of the LLM gateway](docs/gateway-architecture.png)

The travel bot can send its model calls through a LiteLLM gateway instead of calling Groq itself. The gateway holds
the real Groq key, gives the bot a virtual key with a request limit, answers identical requests from a Redis cache,
falls back to a backup model when a call fails and counts tokens and spend. The bot needs no code change: the chart
points `GROQ_BASE_URL` at the gateway. Why this design and what it costs is in
[ADR 0008](docs/adr/0008-litellm-as-llm-gateway.md).

![Path of one request through the gateway](docs/gateway-request-path.png)

The gateway is **off by default**, and the chart renders exactly as before without it. It has no default image,
because the gateway holds the provider key and LiteLLM had supply-chain incidents in March and October 2026. You pin a release
yourself. Each step is one command:

1. Choose a release in the LiteLLM release list. It must be a fixed one (see the supply chain section of
   [ADR 0008](docs/adr/0008-litellm-as-llm-gateway.md): at least 1.114.1 on the 1.114 line, or the fixed patch of
   another line), never a compromised one (1.82.7, 1.82.8, 1.107.0), and preferably a few days old. Read its notes
   and the current security advisories first. The chart's `gateway.yaml` already names v1.114.2; steps 2 to 4 are what is left.
2. Look up the digest of that image with `crane digest ghcr.io/berriai/litellm:<tag>`.
3. Verify the signature. The release notes give the exact `cosign verify` command, which uses the public key of a
   pinned commit. Run it against `ghcr.io/berriai/litellm@sha256:<digest>`. This shows the image came from
   LiteLLM's pipeline. It would not have stopped the October 2026 release, which that pipeline signed itself.
4. Put the tag and the digest into `helm/travelbot/gateway.yaml` and set `enabled: true`. Argo CD reads this file.
5. Put your Groq key in the environment: `export GROQ_API_KEY=<your key>`.
6. Create the Secret of the gateway, with random keys for everything else: `make -C deploy travelbot-gateway-secrets`.
7. Roll out: `TRAVELBOT_VALUES="-f helm/travelbot/gateway.yaml" make -C deploy travelbot-deploy`.
8. Create the virtual key of the bot and restart it: `make -C deploy travelbot-gateway-key` (needs `jq`).

Then test the two promises of the gateway. Send the same request twice through
`kubectl -n travelbot-gateway port-forward svc/litellm 4000:4000`; the answer of the second call carries a cache key
header. Then block the primary model (set a wrong name in `gateway.primary.model`) and check that the backup model
answers. The config keys come from the LiteLLM documentation, and the documentation shows `fallbacks` in two places,
so the second test is the one that matters.

### Test it in a runner

The workflow `travelbot-gateway` does the whole round on a free GitHub runner, with no Groq key: it builds the bot
image, creates a kind cluster with Cilium, installs Kyverno with the policies and Prometheus, starts a **fake model provider** (a small Node script that counts its
calls and can be switched to fail), deploys the bot and the gateway with `ci/gateway-test/values.yaml`, gives the bot
its virtual key and runs `gateway/test.sh`. Start it from the Actions tab (input: the LiteLLM tag, default v1.114.2)
or let it run on changes to the chart. It also looks up the **digest** of the image and checks its signature, and
prints both in the job summary, so a green run hands you the digest for `helm/travelbot/gateway.yaml`.

| Check in `gateway/test.sh` | What it proves |
| --- | --- |
| The bot answers a chat message and the fake provider counted a call | The bot reaches the provider through the gateway |
| The same request twice: the provider counts one call | The cache works |
| Primary model switched to fail: the request still succeeds, the backup counted a call | The fallback works (and which of the two `fallbacks` places in the LiteLLM config wins) |
| A key with a limit of one request a minute: second request gets 429 | Virtual keys and limits work |
| A pod without the bot's label fails to reach the gateway on port 4000 or 4001 | The network rule holds, also for the metrics port |
| Primary and backup model both switched to fail: the request fails | The error path works that the alerts watch |
| The metrics port exports the counters the alert rules use (requests, failed requests, fallbacks, latency) | The metric names in the rules are right |
| Prometheus reports the gateway target as up | Prometheus finds the gateway through the pod annotations and can reach it |
| A pod with a foreign image in the gateway namespace is refused | Kyverno covers the gateway namespace |

You can run the same steps by hand on your own kind cluster: apply `ci/gateway-test/fake-llm.yaml`, create the
ConfigMap `fake-llm-script` from `ci/gateway-test/fake-llm.js`, deploy the chart with the test values plus the image
tag and digest, run `make travelbot-gateway-key`, then `gateway/test.sh` (needs `kubectl`, `curl` and `jq`).

### Metrics and alerts

LiteLLM serves its metrics on a **second port, 4001**, that needs no key (the metrics on the API port need one, and
that stays so). Only that port is annotated for Prometheus, which finds the pod the same way it finds the bot, so
the Prometheus configuration did not change. A network policy lets only Prometheus (namespace `monitoring`) reach
port 4001, so the bot cannot read the metrics. The five gateway alerts are in the alert section below. They use the
metric names from the LiteLLM documentation, and the test checks that a running gateway exports them.

### Policies

The Kyverno policies cover the gateway namespace too. Pods there need a fixed image tag, requests and limits and the
hardened settings, and the registry rule allows exactly `ghcr.io/berriai/litellm`, `redis` and `postgres`. The check
runs three ways: the unit tests (good and bad gateway pods), the rendered chart against all rules, and in the runner
test, where Kyverno is installed and has to refuse a pod with a foreign image.

## Security controls

| Control | Where | What it enforces |
| --- | --- | --- |
| Pod hardening | chart `values.yaml` | non-root (uid 1000), no privilege escalation, read-only root file system, all capabilities dropped, seccomp `RuntimeDefault`, no service account token |
| Input validation | `values.schema.json` | the chart refuses the `latest` tag, missing resources and bad ports before anything reaches the cluster |
| Admission policies | `policies/` | fixed image tag, allowed registries, requests and limits, the pod hardening above. Mode `Enforce`, so a violating pod is not created. They cover `ai-agent-quality-lab` and the gateway namespace `travelbot-gateway`, where only the LiteLLM, Redis and Postgres images are allowed |
| Pod Security Admission | `ci/namespace.yaml` | `restricted` profile as a second, built-in line of defence |
| Network segmentation | chart `networkpolicy.yaml` | default deny in and out, DNS egress only, ingress to the app only from client pods and from Prometheus |
| Policy as code in CI | `k8s.yml` | the same rules run as unit tests, against the rendered chart and against a live cluster |
| Misconfiguration scan | `k8s.yml` | kube-linter and Trivy config scan; Trivy fails on high and critical |
| Least privilege | chart | no Role, no token: the app never calls the Kubernetes API |
| Image supply chain | `image.yml`, `supply-chain/` | image scanned with Trivy, then signed keyless with cosign and published with an SPDX SBOM. Signature and SBOM are verified before the deploy pull request is opened and again on that pull request (`verify-image.yml`). The Kyverno policy `verify-image-signature` only admits images signed by this repository's workflow |
| Runtime detection | platform stack | optional Falco (`-var enable_falco=true`) watches running containers for odd behaviour |
| Availability | chart | two replicas with anti-affinity and topology spread, a PodDisruptionBudget, zero unavailable during a rollout |

NetworkPolicies are only enforced by a CNI that supports them. kind's default does not, so Cilium is
installed instead. The CI job proves it: a pod in another namespace has to time out.

## Post-deploy tests (Chainsaw)

[Kyverno Chainsaw](https://kyverno.github.io/chainsaw/) describes what a deployed cluster must look like as YAML and
runs it with one command, locally (`make e2e`) and in CI. Five tests run in order:

| Test | What it proves |
| --- | --- |
| `01-deployed` | Deployment ready with two replicas and the hardening set, a live pod is Ready with scrape annotations, PodDisruptionBudget, Service, CronJob and the network policies exist, replicas sit on different nodes |
| `02-policies` | Kyverno rejects a pod with the latest tag, one from an unknown registry and a privileged one, and the error names the rule |
| `03-network` | A pod with the client label reaches the app (health, an answer, metrics). The same pod without the label and a pod in another namespace are blocked. The labelled pod is the positive control, so a block cannot be a typo or a DNS problem |
| `04-logging` | The app's logs are searchable in VictoriaLogs |
| `05-evaluation` | The evaluation job succeeds and its quality scores are in the Pushgateway |

The desired state in `01-deployed` is also checked offline against the rendered chart. The tests need
the platform from `make cluster` (Cilium, Kyverno, logging, Prometheus), so they cannot run on a bare cluster.

## Alerts

`observability/alerts/ai-agent-quality-lab.rules.yml` has four groups, unit-tested with `promtool test rules` (16 tests).
OpenTofu loads the same file into Prometheus unchanged.

**Operations**, from the application's `/metrics`: a pod stops answering the scrape, the kill switch is engaged,
more than 5 percent of requests fail, the 95th percentile of `/ask` is above 2 seconds.

**Gateway**, from the LiteLLM metrics (see the gateway section): the gateway stops answering the scrape, a backup
model keeps answering (the primary fails), requests fail even after the fallback, more than 5 percent of requests
fail, the 95th percentile of a model call is above 5 seconds. They stay silent while the gateway is not deployed.

**Quality**, from a scheduled evaluation: the CronJob `ai-agent-quality-lab-eval` (every six hours) runs
`cli eval-metrics`, which evaluates the deployed configuration against all suites and pushes the scores to the
Prometheus Pushgateway. Alerts fire when the overall score drops below 0.85, when any security probe succeeds
(`security < 1`, critical), when the red team score falls below 0.85, when hold-out correctness falls below 0.55,
when critical or high findings are open, and when the job fails, never ran, or is stale (no success for 13 hours).
The thresholds sit below what the shipped configuration reaches offline (overall 0.91, red team 0.92, hold-out
correctness 0.64). Every series carries a `config` label, a short hash of the measured configuration, so a drop can be
tied to the change that caused it.

Alertmanager is off in the demo, so alerts are visible in the Prometheus UI under *Alerts*. Routing to a receiver
(chat, e-mail, webhook) is the next step. The job runs the offline mock model, so it demonstrates the plumbing, not
the quality of a real model; with a live model the same job would measure a live system.

## Run it locally (optional)

Only if you want to work with the cluster yourself. You need Docker, kind, kubectl, Helm, OpenTofu, and for the checks the Kyverno CLI, Chainsaw, kubeconform, tflint and yamllint.

```bash
cd deploy
make lint             # helm lint, yamllint, tofu fmt, tflint
make policy-test      # rules, rendered chart, schemas; no cluster
make cluster          # kind, then Cilium, Kyverno, Argo CD, logging, Prometheus (about 10 minutes)
make image            # build the app, load it into kind
make deploy           # namespace, policies, helm install
make e2e              # Chainsaw tests against the cluster
make forward-app      # curl localhost:8080/health
make forward-logs     # logs at http://localhost:9428/select/vmui, query: "ai-agent-quality-lab"
make down
```

With Argo CD: set `repoURL` in `argocd/application.yaml` to your public fork and apply it (see `argocd/README.md`).
Optional pre-commit hooks: `pip install pre-commit && pre-commit install`.

## Signed images (optional path)

The local demo runs a locally built image. For the supply chain path:

```bash
git tag v0.1.0 && git push --tags      # image.yml: build, scan, push, SBOM, cosign sign + attest
# in a fork, replace the owner (baaamm / Baaamm) in policies/supply-chain/verify-images.yaml and helm/values/signed.yaml
kubectl apply -f deploy/policies/supply-chain/verify-images.yaml
helm upgrade --install ai-agent-quality-lab deploy/helm/ai-agent-quality-lab -n ai-agent-quality-lab -f deploy/helm/values/signed.yaml
```

Check a signature by hand with `cosign verify` and the workflow identity. The policy is not applied by the demo
cluster or by CI, because that would need a published release.

## Choices

The reasons are in the ADRs. In short: Kyverno for policies as testable YAML, VictoriaLogs because Grafana and Loki
are AGPL (this project allows MIT and Apache-2.0 only), two OpenTofu stacks so no provider is configured from a
resource that does not exist yet, one Helm chart as the single source for CI, local runs and Argo CD, and kind with
Cilium because it is free and reproducible. Credentials for a live model belong in a Kubernetes Secret created
outside Git, never in this repository.

## Host hardening (Ansible)

Below the cluster sit servers and virtual machines. `deploy/ansible/` holds a small role, `linux_hardening`, for
Debian-family hosts: SSH, kernel parameters, unused file systems, file permissions, automatic updates, audit rules,
sudo, an nftables firewall with default-deny input, and a check that AppArmor runs. It uses built-in modules only, every control is a documented variable, and a read-only `verify.yml` audits the
effective state (`sshd -T`, `sysctl -n`, `stat`). CI applies the role to a fresh Ubuntu 24.04 runner twice and fails if
the second run changes anything. Details, limits and the lock-out warning are in `deploy/ansible/README.md`.

## Not covered

- Everything runs on a laptop or a CI runner: no real multi-zone high availability, no node failure test.
- No ingress, TLS or user authentication in front of the app. kind has no load balancer, and the common ingress
  controller is being retired, so access is by port-forward. A real setup adds the Gateway API, certificates
  (cert-manager) and an identity-aware proxy.
- Falco is optional and only wired, not tested: default rules, none written for this app.
- Alerts have no Alertmanager routing and no dashboard (Grafana is AGPL). The quality alerts watch the evaluation of
  the deployed configuration; they do not watch the optimizer's rounds or benchmark runs.
- State is local. A team would use a remote backend with locking and commit `.terraform.lock.hcl` after the first `init`.
- Chart versions are pinned. Cilium, Kyverno, Argo CD, Prometheus, VictoriaLogs and Fluent Bit were installed on
  GitHub runners. The Falco version comes from Artifact Hub (checked on 2026-12-20) and was not installed yet. Dependabot
  proposes provider and action bumps, not chart versions inside the stacks.

## What was verified

| Check | Status |
| --- | --- |
| Kyverno CLI tests: 121 expectations on good and bad pods (65 for the app namespace, 56 for the gateway namespace) | **passed** (Kyverno CLI 1.14.4) |
| The rendered LLM gateway (LiteLLM, Redis, Postgres) against all policies: 32 passed, 0 failed. With the Redis image changed to a foreign one, the registry rule refuses it | **passed** (Kyverno CLI 1.14.4) |
| Rendered chart against all policies, kubeconform schema check, kube-linter | **passed** (rendered with a small own renderer for the used template subset, see below) |
| Chart `values.schema.json`: defaults accepted, `latest` tag rejected | **passed** (JSON Schema, Python) |
| Alert rules: `promtool check rules` (19 rules) and 16 unit tests, among them the five gateway alerts | **passed** (promtool 3.5.0) |
| `eval-metrics` command: offline run (under one second), unit tests for the Prometheus text and the push | **passed** |
| yamllint (strict), actionlint with shellcheck, tflint, `tofu fmt`, `make -n` | **passed** |
| App with the cluster config: `/health`, `/ask`, `/metrics`; unit test for metrics; full test suite | **passed** locally |
| Chainsaw tests: `chainsaw lint` on all five tests and the configuration; desired-state files match the rendered chart; test pods pass the Kyverno policies | **passed** (Chainsaw 0.2.15) |
| Chainsaw tests against a live cluster (kind) | **passed** on GitHub, 2027-01-02 (`k8s` workflow) |
| Ansible role: `ansible-lint` (production profile), syntax check; applied for real on Ubuntu 24.04 in a container: first run changes, second run `changed=0`, `verify.yml` passes, drift is detected | **passed** (ansible-core 2.22.1, ansible-lint 26.11.1). The container has no systemd, so the auditd service, the firewall unit and the AppArmor checks were not exercised |
| Firewall rules: `nft -c` syntax check, loaded in a throw-away network namespace, reload is atomic; between two namespaces the allowed port connects, another port times out, ping works, and without the table the port connects | **passed** |
| Ansible workflow on a GitHub runner: role applied twice without changes the second time, hardened state verified | **passed** on GitHub, 2026-12-29 |
| `helm lint`, `helm template` with the real Helm | **passed** on GitHub, 2027-01-02 (`k8s` workflow) |
| `tofu init` (without a backend), `tofu validate`, `tofu test` | **passed** on GitHub, 2027-01-02 (`k8s` workflow) |
| Trivy misconfiguration scan of the chart | **passed** on GitHub, 2027-01-02 (`k8s` workflow) |
| kind, Cilium, Kyverno, logging and Prometheus in the cluster | **passed** on GitHub, 2027-01-02 (`k8s` workflow) |
| Argo CD deploys the travel bot and the monitoring from Git (kind, `travelbot-simulate` workflow) | **passed** on GitHub, 2027-01-02 |
| Falco in a cluster | **not run** |
| LLM gateway: chart rendered with and without the gateway (without: identical to before), 18 of 19 resources schema-valid, kube-linter, shellcheck on the two scripts | **passed** (own renderer, kubeconform 0.6.7, kube-linter 0.7.6; the Cilium policy has no schema and was skipped) |
| LLM gateway test workflow: actionlint, yamllint, shellcheck on `test.sh`, the fake provider run on its own (counts, both failure switches), the metric and Prometheus helper functions against local stand-ins, test values rendered and schema-checked | **passed** |
| LLM gateway in a cluster with a fake provider: start, cache hit, fallback, virtual key and limit, network rule, metrics port, Prometheus scrape, Kyverno admission (`travelbot-gateway` workflow) | **passed** on GitHub, 2027-01-01 |
| LLM gateway with a live Groq account | **not run** |
| Network, log and evaluation-job checks in CI (Chainsaw tests 03 to 05) | **passed** on GitHub, 2027-01-02 (`k8s` workflow) |
| Queue mode in a kind cluster, with and without the LLM gateway (`travelbot-queue` workflow): scale from and to zero, a booking across two worker pods, 20 messages at once, logs in VictoriaLogs | **passed** on GitHub, 2027-01-01 |
| Queue mode: 8 active and 8 waiting messages start 4 workers (slow fake model, `travelbot-queue` workflow) | **passed** on GitHub, 2027-01-01 |
| Queue mode under lasting load | **not run** |
| Image workflow and cosign: build, scan, signing (v1.3.0), verification of signature and SBOM (`verify-image.yml`) | **passed** on GitHub, 2026-12-30 |

The own renderer is a temporary test aid (about 100 lines, not part of the repository). It is not Helm, so
a passing render here does not replace `helm lint`.
