/** Upper bound for the setting, so a typo like 400 cannot flood the model provider. */
export const MAX_CONCURRENCY = 32;

/**
 * Reads how many tasks may run at the same time from TRAVELBOT_CONCURRENCY.
 * Unset means 1, which keeps the old behaviour: one task after the other.
 */
export function readConcurrency(raw: string | undefined): number {
  if (raw === undefined || raw === "") {
    return 1;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_CONCURRENCY) {
    throw new Error(`TRAVELBOT_CONCURRENCY must be a whole number from 1 to ${MAX_CONCURRENCY}`);
  }
  return value;
}

/**
 * Runs `task` for every item, with at most `limit` tasks at the same time. The results keep the
 * order of the items. After the first failure no new task starts, the tasks already running finish,
 * and then the first error is thrown.
 */
export async function mapWithLimit<Item, Result>(
  items: readonly Item[],
  limit: number,
  task: (item: Item, index: number) => Promise<Result>,
): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let nextIndex = 0;
  let firstError: unknown;
  let failed = false;

  const worker = async (): Promise<void> => {
    while (!failed && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await task(items[index] as Item, index);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
  };

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, worker));
  if (failed) {
    throw firstError;
  }
  return results;
}
