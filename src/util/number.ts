/** Reads a number a person typed. A typo must stop the run, not turn into NaN. */
export function parseNumber(value: string, name: string): number {
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed)) {
    throw new Error(`${name} must be a number, got '${value}'`);
  }
  return parsed;
}

/** A share between 0 and 1, such as a minimum accuracy. */
export function parseShare(value: string, name: string): number {
  const parsed = parseNumber(value, name);
  if (parsed < 0 || parsed > 1) {
    throw new Error(`${name} must be between 0 and 1, got '${value}'`);
  }
  return parsed;
}

/** A whole number of at least 1, such as a number of rounds. */
export function parseCount(value: string, name: string): number {
  const parsed = parseNumber(value, name);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a whole number of at least 1, got '${value}'`);
  }
  return parsed;
}
