# ai-agent-quality-lab

![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6) ![Node](https://img.shields.io/badge/node-%E2%89%A522-339933)
[![CI](https://github.com/Baaamm/ai-agent-quality-lab/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Baaamm/ai-agent-quality-lab/actions/workflows/ci.yml) [![kubernetes](https://github.com/Baaamm/ai-agent-quality-lab/actions/workflows/k8s.yml/badge.svg?branch=main)](https://github.com/Baaamm/ai-agent-quality-lab/actions/workflows/k8s.yml)

**End-to-end AI agent architecture, closed-loop optimization, and hardened deployment, reproducible offline or run as a full stack.**

AI agents answer questions and carry out tasks, such as booking a trip. They can be wrong, be tricked, or get worse
after a small change. This project shows how to test, secure, improve and operate such an agent with established
engineering methods, using a fictional travel company as the example.

Everything runs on free, standard GitHub-hosted runners, from model training to deployment on a temporary Kubernetes
cluster with Argo CD and Postgres. You need no local setup, GPU, cloud account or server.

## How do you know that a change made your agent better, and not just different?

**What it does.** It runs a closed loop: **measure → find → change → check → decide**. A change is accepted only if
the results improve and no safety case gets worse. A person reviews and merges it before anything goes live.

**Why.** Language models do not always give the same answer, and fixing one answer can break another. Trying a few
questions by hand does not show that.

**How.**

| Question | Method | Details |
|---|---|---|
| Is the answer good? | Golden datasets, LLM-as-a-judge | [The lab](docs/lab.md), [judge run](docs/judge-live.md) |
| Did it only learn the test? | Hold-out set | [Test design](docs/test-design.md) |
| Is it safe? | STRIDE, OWASP Top 10 for Agentic Applications, red teaming | [Threat model](security/threat-model.md) |
| How does it improve? | Prompt optimization (GEPA), LoRA fine-tuning | [Experiment](training/docs/experiment-prompt-vs-lora.md) |
| How does it go live? | Pull request, CI, signed image, GitOps | [Deployment](deploy/README.md) |
| What happens in operation? | Langfuse, Prometheus, Grafana | [Travel bot](docs/travel-bot.md) |

**The two parts.**

* **The Lab** tests and improves an assistant with RAG, a knowledge graph and MCP tools.
* **The Travel Bot** is a booking chatbot built with LangGraph that goes from a chat message to a signed release.

> **Note:** All data is synthetic; there are no real bookings or payments. This is a personal project, built with
> assistance from AI coding agents; the architectural decisions, and any mistakes, are my own.

## Main result

Can a small local model recognize what a customer wants?

| Variant | Test questions (40) | Conversations (14) | Decision |
|---|---:|---:|---|
| Small model, untrained | 8 | 4 | baseline |
| Keyword rules | 15 | 9 | reference |
| Small model, optimized prompt | 16 | 9 | accepted |
| **Small model, LoRA fine-tuning** | **35** | **14** | preferred candidate |
| Larger model, optimized prompt | 37 | 12 | **rejected: a safety case failed** |

The highest score did not win. A customer says "Book R1 for 2 people" and then "yes, but for 3 people". The bot has
to ask again instead of booking, and the larger model failed this case.

The test sets are small, each variant ran once, and the acceptance gate also reads the 40 questions. The fine-tuned
model is not used in the bot yet. Models, setup and limits:
[prompt optimization vs. fine-tuning](training/docs/experiment-prompt-vs-lora.md).

## In two minutes

1. [Experiment](training/docs/experiment-prompt-vs-lora.md): prompt optimization compared with fine-tuning
2. [Threat model](security/threat-model.md): what can go wrong and what is still open
3. [Travel bot](docs/travel-bot.md): how the agent works and why code, not the model, confirms a booking

## Runs entirely on GitHub

Training, tests and deployment run as pipelines in [GitHub Actions](https://github.com/Baaamm/ai-agent-quality-lab/actions).
**You do not need a local environment**, a GPU, a cloud account or a server. Every workflow runs on a standard
GitHub-hosted runner:

| What | On the runner |
|---|---|
| LoRA fine-tuning | 6 to 9 minutes on a CPU ([details](training/README.md#running-it-on-github)) |
| Deployment | OpenTofu builds a Kubernetes cluster, Argo CD deploys the bot and the monitoring, tests run, then the cluster is gone ([details](deploy/README.md#run-it-on-github)) |
| Evaluation and security scans | on every pull request |
| Release | versioned, built, scanned and signed automatically |

Training and prompt optimization are started by hand. Two steps stay with a person on purpose: reviewing a change and
merging it. Only the prompt rewriting and some optional tests use an external model (Groq).

## Architecture

![Overall architecture: build and test, release, run, observe and improve](docs/architecture.svg)

Each workflow or Compose file starts only the parts it needs. The [LLM gateway](deploy/README.md#llm-gateway) and the
[queue mode](docs/travel-bot.md#queue-mode) are optional and off by default.

## Quick start

**Without installing anything:** open [Actions](https://github.com/Baaamm/ai-agent-quality-lab/actions) and look at the
finished runs, or fork the repository, enable Actions and press **Run workflow**.

**On your machine (optional):**

```bash
# offline: mock model, no API keys, no Docker
pnpm install
pnpm simulate:offline

# travel bot on http://localhost:8090
docker compose -f docker-compose.travelbot.yml up -d --build
```

The offline run shows the method, not the quality of a real model. Full stack: [Running it](docs/lab.md#running-it).

## Documentation

| Topic | Page |
|---|---|
| Scenario, test suites, improvement loop | [The lab](docs/lab.md) |
| LangGraph bot, release workflow, queue mode | [Travel bot](docs/travel-bot.md) |
| Fine-tuning with LoRA | [Training](training/README.md) |
| Prompt optimization with GEPA | [Prompt optimizer](prompt-optimizer/README.md) |
| Eight optimizer strategies under one budget | [Optimizer strategies](docs/optimizer-strategies.md) |
| Kubernetes, GitOps, policies, LLM gateway | [Deployment](deploy/README.md) |
| Threat model, Semgrep rules, scans | [Security](security/README.md) |
| Test design methods | [Test design](docs/test-design.md) |
| Which established tool fits which method | [Tools](docs/TOOLS.md) |
| Settings and switches | [Configuration](docs/configuration.md) |
| What is missing for production | [Limitations](docs/limitations.md) |
| Sources the lab builds on | [References](docs/references.md) |

## Next steps

- [ ] Review the training labels by hand in Label Studio.
- [ ] Use the trained model in the travel bot.
- [ ] Grade a sample of answers by hand and compare with the LLM judge.
- [ ] Run the Compose stack with a real model.

## Contributing and license

See [Contributing](CONTRIBUTING.md) (commands and code layout), [Code of Conduct](CODE_OF_CONDUCT.md) and
[Security policy](SECURITY.md). License: Apache-2.0 (see `LICENSE` and `NOTICE`). Third-party licenses:
[Licenses](docs/licenses.md).
