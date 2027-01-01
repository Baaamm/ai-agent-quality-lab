type Fields = Record<string, string | number | boolean | string[]>;

function write(level: "info" | "warn" | "error", message: string, fields: Fields): void {
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg: message, ...fields });
  process.stdout.write(`${line}\n`);
}

/** One JSON object per line, so the log collector can search by field. Never log message texts. */
export const log = {
  info: (message: string, fields: Fields = {}) => write("info", message, fields),
  warn: (message: string, fields: Fields = {}) => write("warn", message, fields),
  error: (message: string, fields: Fields = {}) => write("error", message, fields),
};
