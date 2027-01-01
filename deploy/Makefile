# Local convenience wrapper. Needs: docker, kind, kubectl, helm (for CI parity), tofu, kyverno.
CLUSTER ?= ai-agent-quality-lab
IMAGE   ?= ai-agent-quality-lab:local

.PHONY: ansible-lint harden-check e2e lint policy-test cluster image policies deploy forward-app forward-logs down

ansible-lint: ## Host hardening role: syntax check and ansible-lint (pip install -r ansible/requirements.txt)
	cd ansible && ansible-lint

harden-check: ## Preview what the hardening role would change on the hosts in ansible/inventory
	cd ansible && ansible-playbook playbooks/harden.yml --check --diff

e2e: ## Post-deploy tests against the current kubectl context (after make cluster image deploy)
	chainsaw test tests/chainsaw --config tests/chainsaw/.chainsaw.yaml

lint: ## Chart, manifests, YAML, workflows and OpenTofu
	helm lint helm/ai-agent-quality-lab -f helm/values/kind.yaml
	yamllint -c ../.yamllint.yaml .
	chainsaw lint configuration -f tests/chainsaw/.chainsaw.yaml
	for t in tests/chainsaw/*/chainsaw-test.yaml; do chainsaw lint test -f $$t; done
	tofu fmt -check -recursive infra
	tflint --chdir infra --recursive

policy-test: ## Policy unit tests, no cluster needed
	kyverno test policies/tests
	helm template ai-agent-quality-lab helm/ai-agent-quality-lab -n ai-agent-quality-lab -f helm/values/kind.yaml > /tmp/rendered.yaml
	kyverno apply policies/*.yaml --resource /tmp/rendered.yaml
	kubeconform -strict -summary /tmp/rendered.yaml
	helm template travelbot helm/travelbot -n ai-agent-quality-lab --set gateway.enabled=true --set gateway.image.tag=ci \
	  --set gateway.image.digest=sha256:0000000000000000000000000000000000000000000000000000000000000000 > /tmp/rendered-gateway.yaml
	kyverno apply policies/*.yaml --resource /tmp/rendered-gateway.yaml
	helm template travelbot helm/travelbot -n ai-agent-quality-lab -f helm/travelbot/queue.yaml > /tmp/rendered-queue.yaml
	kyverno apply policies/*.yaml --resource /tmp/rendered-queue.yaml

cluster: ## kind + Cilium + Kyverno + Argo CD + logging + Prometheus (about 10 minutes)
	tofu -chdir=infra/stacks/cluster init
	tofu -chdir=infra/stacks/cluster apply
	tofu -chdir=infra/stacks/platform init
	tofu -chdir=infra/stacks/platform apply

image: ## Build the app and load it into kind
	docker build -t $(IMAGE) ..
	kind load docker-image $(IMAGE) --name $(CLUSTER)

policies:
	kubectl apply -f ci/namespace.yaml
	kubectl apply -f policies/disallow-latest-tag.yaml -f policies/require-resources.yaml \
	  -f policies/pod-security.yaml -f policies/restrict-registries.yaml

deploy: policies ## Roll out the app (or let Argo CD do it)
	helm upgrade --install ai-agent-quality-lab helm/ai-agent-quality-lab -n ai-agent-quality-lab -f helm/values/kind.yaml --wait --timeout 3m

forward-app:
	kubectl -n ai-agent-quality-lab port-forward svc/ai-agent-quality-lab 8080:8080

forward-logs: ## Log UI at http://localhost:9428/select/vmui
	kubectl -n logging port-forward svc/victoria-logs-victoria-logs-single-server 9428:9428

down:
	tofu -chdir=infra/stacks/platform destroy -auto-approve
	tofu -chdir=infra/stacks/cluster destroy -auto-approve

.PHONY: travelbot-secrets travelbot-deploy
travelbot-secrets: ## Random database and queue passwords, kept only in the cluster
	kubectl create namespace ai-agent-quality-lab --dry-run=client -o yaml | kubectl apply -f -
	kubectl create namespace travelbot-data --dry-run=client -o yaml | kubectl apply -f -
	@if kubectl -n travelbot-data get secret travelbot-db >/dev/null 2>&1; then echo "secret exists"; else \
	  pw=$$(openssl rand -hex 24); \
	  kubectl -n travelbot-data create secret generic travelbot-db --from-literal=password=$$pw && \
	  kubectl -n ai-agent-quality-lab create secret generic travelbot-db \
	    --from-literal=url=postgres://travelbot:$$pw@postgres.travelbot-data.svc:5432/travelbot; fi
	@if kubectl -n travelbot-data get secret travelbot-queue >/dev/null 2>&1; then echo "secret exists"; else \
	  pw=$$(openssl rand -hex 24); \
	  kubectl -n travelbot-data create secret generic travelbot-queue --from-literal=password=$$pw && \
	  kubectl -n ai-agent-quality-lab create secret generic travelbot-queue --from-literal=password=$$pw \
	    --from-literal=url=redis://:$$pw@valkey.travelbot-data.svc:6379; fi

# With queue and workers: TRAVELBOT_VALUES="-f helm/travelbot/queue.yaml" make travelbot-deploy
# With the LLM gateway: TRAVELBOT_VALUES="-f helm/travelbot/gateway.yaml" make travelbot-deploy
TRAVELBOT_VALUES ?=
travelbot-deploy: policies travelbot-secrets ## Travel bot and its Postgres (after make cluster image)
	helm template travelbot helm/travelbot -n ai-agent-quality-lab $(TRAVELBOT_VALUES) | kubectl apply -f -

.PHONY: travelbot-gateway-secrets travelbot-gateway-key
travelbot-gateway-secrets: ## Random keys for the LLM gateway (needs GROQ_API_KEY in the environment)
	gateway/secrets.sh

travelbot-gateway-key: ## Virtual key for the bot at the running gateway (needs jq)
	gateway/bot-key.sh
