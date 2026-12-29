# 0008: LiteLLM as the LLM gateway between the bot and the model provider

**Status:** accepted

**Context.** The travel bot called Groq directly with one shared key. That has three problems. A rate limit hits the bot at once, and its own retry loop can only wait. The Groq key sits in the bot's namespace, next to the code that handles customer text. And nobody can say which part of the system used how many tokens. A gateway between the bot and the provider solves all three in one place.

Options looked at: LiteLLM (Python, MIT, many providers, virtual keys, budgets, fallbacks, Redis cache, Prometheus callback), Envoy AI Gateway (Kubernetes-native, Apache-2.0, built on the Gateway API), Portkey (MIT, but acquired in May 2026, so the future of the open part is unclear), Bifrost (Go, very low overhead, independent benchmarks disagree) and building a small proxy ourselves.

**Decision.** LiteLLM in its own namespace `travelbot-gateway`, with its own Postgres (keys and spend) and Redis (response cache). The bot already speaks the Groq protocol, which is OpenAI compatible, so it needs **no code change**: the chart sets `GROQ_BASE_URL` to the gateway and `GROQ_MODEL` to the primary model name. The bot's `GROQ_API_KEY` becomes a virtual key of the gateway with a request limit and an end date. The real Groq key is only in the gateway namespace. The chart switches the gateway on with `gateway.enabled`; it is off by default and the render without it is identical to before.

How a call runs: check the key and its limit, look up the cache, call the primary model with a timeout and retries, fall back to the backup models in order, count tokens and spend, store the answer in the cache, return it. Only identical requests hit the cache. The bot sends temperature 0, so the intent classification of the same text is answered from Redis.

Why LiteLLM and not building it: the parts that matter in production (virtual keys, spend tracking, fallbacks) are the parts that are tedious and risky to write. A homegrown proxy would be a learning exercise with fewer features. Why not Envoy AI Gateway: it is a good fit for a larger Kubernetes platform, but it needs the Gateway API and more moving parts than this demo has room for. It stays the candidate if the gateway ever serves many teams.

**Supply chain.** LiteLLM had two supply-chain incidents in 2026, and the gateway holds the provider key, so it is a high-value target.
- 24 March: two PyPI releases, 1.82.7 and 1.82.8, carried a credential stealer. The official proxy image was reported as not affected.
- 21 October: LiteLLM's own release pipeline built, signed and published a malicious 1.107.0, to PyPI and to the container registry. A cosign signature therefore proves that an image came from their pipeline, not that it is safe.

On 18 December 2026 LiteLLM also published five security advisories for the proxy, two of them critical. The first patch on each release line that clears all five is 1.108.33, 1.112.9, 1.113.7 and 1.114.1. The lines 1.109 to 1.111 have no fix. The latest release seen on 19 December was 1.114.2.

The chart therefore has **no default image tag and no default digest** and refuses to render without both. The rule for choosing: a release from a fixed line (at least the patches above), never one of the compromised versions, and not on its release day, so that the community has had a few days to find problems. Then pin the digest. The cosign check stays as one control, next to a vulnerability scan of the image. The pod runs as a non-root user with a read-only root filesystem and no capabilities, and a network policy lets only the bot call it and lets it talk only to its two stores and to `api.groq.com`. These facts change quickly: read the current advisories before pinning.

The release chosen for the demo is **v1.114.2**: it sits on the 1.114 line, which is fixed from 1.114.1, and it was published on 19 December 2026. Its tag is in `helm/travelbot/gateway.yaml`. The digest is not, because the image registry was not reachable where this was built. The gateway stays off until someone has looked it up, verified the signature and set it.

**Consequences.**
- One more component to run and patch. Memory use of LiteLLM is high compared with the bot (the chart asks for 768 Mi and allows 2 Gi).
- The cache stores customer text in Redis for one hour. It is in memory only, and the gateway namespace is closed to everyone but the gateway. A real system would also decide whether a customer message may be cached at all.
- Every call has one more hop, so latency goes up a little. A cache hit is faster than a provider call.
- The bot sends one model name, so there is no routing by task yet. Routing between a small local model and a large hosted one needs a second model name in the bot. The LoRA model from `training/` would be the first target.
- The Kyverno policies cover the gateway namespace too, next to its Pod Security labels (restricted). The registry rule there is stricter than in the app namespace: only the LiteLLM, Redis and Postgres images. The price is that a new image for the gateway needs a policy change.
- The metrics on the API port need a key, so Prometheus would have to hold one. LiteLLM can serve metrics on a second port (4001) without a key instead. The chart uses that port, annotates only it for Prometheus and lets only Prometheus reach it through a network policy. The alternative, a key in the Prometheus configuration, would have meant a secret in a second namespace. The cost: the port is open to everything that may pass the network policy, so the rule has to hold (the runner test checks it). Five alerts watch the gateway; they use metric names from the LiteLLM documentation.

**Not verified.** None of this has run in a cluster. The workflow `travelbot-gateway` is prepared to test it with a fake provider, with Kyverno and Prometheus installed, and to look up the image digest; it has not run yet. The alert rules are unit-tested with promtool, but the metric names in them come from the documentation until a running gateway has shown them. Rendering and schema checks passed (kubeconform, kube-linter). The fallback and the cache have not been tried against a live Groq account. The configuration keys come from the LiteLLM documentation, which shows `fallbacks` in two places without saying which one wins, so the first test is to block the primary model and watch the backup answer. A backup model must accept the settings the bot sends; the gateway drops settings it knows are unsupported, but a value the backup rejects would still fail.
