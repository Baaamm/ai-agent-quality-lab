import { pathToFileURL } from "node:url";

/** True when Node was started with this module. Works for paths with spaces or other special signs. */
export function isMainModule(moduleUrl: string, startedFile = process.argv[1]): boolean {
  return startedFile !== undefined && moduleUrl === pathToFileURL(startedFile).href;
}
