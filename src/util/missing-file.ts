/** True if reading failed only because the file does not exist. */
export const isMissingFile = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === "ENOENT";
