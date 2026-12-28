import { z } from "zod";
import { describeVotes } from "./propose.js";
import { isTrainingLabel, type LabeledText, type Proposal, TRAINING_LABELS } from "./types.js";

export const PROJECT_TITLE = "Travel bot intents";
const PREDICTION_VERSION = "proposal-v1";

/** The labeling screen: the message, who voted what, and one choice. */
export const LABEL_CONFIG = `<View>
  <Text name="text" value="$text"/>
  <Header value="Votes of the automatic labelers"/>
  <Text name="votes" value="$votes"/>
  <Choices name="intent" toName="text" choice="single" showInline="true">
${TRAINING_LABELS.map((label) => `    <Choice value="${label}"/>`).join("\n")}
  </Choices>
</View>`;

export interface LabelStudioTask {
  data: { text: string; votes: string };
  predictions: Array<{
    model_version: string;
    result: Array<{
      from_name: string;
      to_name: string;
      type: "choices";
      value: { choices: string[] };
    }>;
  }>;
}

/** The proposal becomes the pre-selected answer, so the reviewer only has to confirm or change it. */
export function toTask(proposal: Proposal): LabelStudioTask {
  return {
    data: { text: proposal.text, votes: describeVotes(proposal.votes) },
    predictions: [
      {
        model_version: PREDICTION_VERSION,
        result: [
          {
            from_name: "intent",
            to_name: "text",
            type: "choices",
            value: { choices: [proposal.label] },
          },
        ],
      },
    ],
  };
}

const ExportedTasksSchema = z.array(
  z.object({
    data: z.object({ text: z.string() }),
    annotations: z
      .array(
        z.object({
          was_cancelled: z.boolean().optional(),
          updated_at: z.string().optional(),
          result: z.array(
            z.object({ value: z.object({ choices: z.array(z.string()).optional() }) }),
          ),
        }),
      )
      .default([]),
  }),
);

/** Tasks nobody has annotated, or only skipped, are left out. The newest annotation of a task wins. */
export function parseExport(json: unknown): LabeledText[] {
  const reviewed: LabeledText[] = [];
  for (const task of ExportedTasksSchema.parse(json)) {
    const newestFirst = task.annotations
      .filter((annotation) => !annotation.was_cancelled)
      .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
    const choice = newestFirst[0]?.result[0]?.value.choices?.[0];
    if (isTrainingLabel(choice)) {
      reviewed.push({ text: task.data.text, label: choice });
    }
  }
  return reviewed;
}

const ProjectsSchema = z.union([
  z.array(z.object({ id: z.number(), title: z.string() })),
  z.object({ results: z.array(z.object({ id: z.number(), title: z.string() })) }),
]);

export interface LabelStudioOptions {
  baseUrl: string;
  token: string;
  /** "Token" for legacy tokens, "Bearer" for personal access tokens. */
  scheme?: "Token" | "Bearer";
}

/** Small client for the three things the pipeline needs: a project, tasks in, annotations out. */
export class LabelStudioClient {
  constructor(
    private readonly options: LabelStudioOptions,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async ensureProject(title = PROJECT_TITLE): Promise<number> {
    const listed = ProjectsSchema.parse(await this.request("GET", "/api/projects"));
    const projects = Array.isArray(listed) ? listed : listed.results;
    const existing = projects.find((project) => project.title === title);
    if (existing) {
      return existing.id;
    }
    const created = z
      .object({ id: z.number() })
      .parse(await this.request("POST", "/api/projects", { title, label_config: LABEL_CONFIG }));
    return created.id;
  }

  /** Importing twice would create every task twice, so only unknown texts are sent. */
  async importNewTasks(projectId: number, tasks: readonly LabelStudioTask[]): Promise<number> {
    const known = await this.knownTexts(projectId);
    const fresh = tasks.filter((task) => !known.has(task.data.text));
    if (fresh.length > 0) {
      await this.request("POST", `/api/projects/${projectId}/import`, fresh);
    }
    return fresh.length;
  }

  async exportAnnotations(projectId: number): Promise<LabeledText[]> {
    return parseExport(
      await this.request("GET", `/api/projects/${projectId}/export?exportType=JSON`),
    );
  }

  private async knownTexts(projectId: number): Promise<Set<string>> {
    const all = await this.request(
      "GET",
      `/api/projects/${projectId}/export?exportType=JSON&download_all_tasks=true`,
    );
    const tasks = z.array(z.object({ data: z.object({ text: z.string() }) })).parse(all);
    return new Set(tasks.map((task) => task.data.text));
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.fetchFn(new URL(path, this.options.baseUrl), {
      method,
      headers: {
        authorization: `${this.options.scheme ?? "Token"} ${this.options.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(`Label Studio ${method} ${path} failed: HTTP ${response.status}`);
    }
    return response.json();
  }
}
