/** Detects an agent stuck repeating the same call with the same outcome. */
export class LoopDetector {
  private last = "";
  private repeats = 0;

  constructor(private readonly threshold = 3) {}

  /** Returns true once the identical signature was seen `threshold` times in a row. */
  record(signature: string): boolean {
    if (signature === this.last) {
      this.repeats += 1;
    } else {
      this.last = signature;
      this.repeats = 1;
    }
    return this.repeats >= this.threshold;
  }
}

const ALLOWED_EMAILS = /^(customerservice|emergency)@testcomp\.example$/i;
const ALLOWED_PHONES = new Set(["+00 000 1234567"]);

/** Masks e-mail addresses and phone numbers that are not on the public allow-list. */
export function maskPii(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (match) =>
      ALLOWED_EMAILS.test(match) ? match : "[EMAIL REMOVED]",
    )
    .replace(/\+\d{2}[\d /-]{7,}\d/g, (match) =>
      ALLOWED_PHONES.has(match.trim()) ? match : "[PHONE REMOVED]",
    );
}
