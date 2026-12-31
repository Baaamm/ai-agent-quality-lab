# Inspiration and references

[Back to the README](../README.md)

The lab is inspired by the following work. The implementations here are small teaching versions.

## Guidance

- Anthropic, [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents):
  graders, balanced test cases and repeated trials.
- Anthropic, [Define success criteria and build evaluations](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests):
  measurable scores and automated grading.
- Anthropic, [Mitigate jailbreaks and prompt injections](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks):
  input filtering, restricted tools and red-team tests.
- Anthropic, [Building effective AI agents](https://www.anthropic.com/engineering/building-effective-agents):
  routing, agent loops and tool design.
- [OWASP Top 10 for LLM Applications 2026](https://genai.owasp.org/top-10-for-llm-applications-2026/):
  common security risks of LLM applications.

## Methods

- **RAG:** Lewis et al., [Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks](https://arxiv.org/abs/2005.11401).
- **GraphRAG:** [From Local to Global](https://arxiv.org/abs/2404.16130). This lab only follows links between
  documents and builds no community summaries.
- **LLM as a judge:** Zheng et al., [Judging LLM-as-a-Judge](https://arxiv.org/abs/2306.05685).
- **RAG metrics:** [Ragas](https://arxiv.org/abs/2309.15217). The metrics here are own, simplified versions.
- **Prompt optimization:** [GEPA](https://arxiv.org/abs/2507.19457), used through the
  [`gepa`](https://github.com/gepa-ai/gepa) library.
- **Fine-tuning (experiment):** [LoRA](https://arxiv.org/abs/2106.09685).
- **Tool integration:** [Model Context Protocol](https://modelcontextprotocol.io).
