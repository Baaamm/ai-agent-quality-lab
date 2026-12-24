import { llmStats } from "./understand.js";

const BUCKETS = [0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30];

export class BotMetrics {
  private readonly nodes = new Map<string, number>();
  private readonly buckets = BUCKETS.map(() => 0);
  private sum = 0;
  private count = 0;
  private errors = 0;

  turn(path: readonly string[], seconds: number): void {
    for (const node of path) {
      this.nodes.set(node, (this.nodes.get(node) ?? 0) + 1);
    }
    BUCKETS.forEach((bound, i) => {
      if (seconds <= bound) {
        this.buckets[i] = (this.buckets[i] ?? 0) + 1;
      }
    });
    this.sum += seconds;
    this.count += 1;
  }

  error(): void {
    this.errors += 1;
  }

  render(): string {
    return [
      "# TYPE travelbot_node_total counter",
      ...[...this.nodes]
        .sort()
        .map(([node, count]) => `travelbot_node_total{node="${node}"} ${count}`),
      "# TYPE travelbot_errors_total counter",
      `travelbot_errors_total ${this.errors}`,
      "# TYPE travelbot_llm_total counter",
      `travelbot_llm_total{result="ok"} ${llmStats.ok}`,
      `travelbot_llm_total{result="fallback"} ${llmStats.fallback}`,
      "# TYPE travelbot_turn_duration_seconds histogram",
      ...BUCKETS.map(
        (bound, i) => `travelbot_turn_duration_seconds_bucket{le="${bound}"} ${this.buckets[i]}`,
      ),
      `travelbot_turn_duration_seconds_bucket{le="+Inf"} ${this.count}`,
      `travelbot_turn_duration_seconds_sum ${this.sum}`,
      `travelbot_turn_duration_seconds_count ${this.count}`,
      "",
    ].join("\n");
  }
}
