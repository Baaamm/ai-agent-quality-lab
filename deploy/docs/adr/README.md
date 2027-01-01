# Architecture decision records

Short notes on why the platform looks the way it does. Each record states the context, the decision and what it costs.

| No. | Decision |
| --- | --- |
| [0001](0001-kyverno-for-admission-policies.md) | Kyverno for admission policies |
| [0002](0002-victorialogs-instead-of-loki.md) | VictoriaLogs instead of Loki and Grafana |
| [0003](0003-two-opentofu-stacks-and-modules.md) | Two OpenTofu stacks and small modules |
| [0004](0004-helm-chart-for-the-app.md) | A Helm chart for the app, Argo CD for delivery |
| [0005](0005-kind-with-cilium.md) | kind with Cilium, no cloud |
| [0006](0006-chainsaw-for-post-deploy-tests.md) | Chainsaw for post-deploy tests |
| [0007](0007-ansible-for-host-hardening.md) | Ansible for host hardening, tested for idempotence |
| [0008](0008-litellm-as-llm-gateway.md) | LiteLLM as the LLM gateway between the bot and the model provider |
| [0009](0009-queue-and-workers-for-the-travel-bot.md) | A queue and stateless workers for the travel bot |
