import path from "path";
import { BASE_PATH, LIGHT_PROTOCOL_PROGRAMS_DIR_ENV } from "./constants";

/**
 * Directory for downloaded Light Protocol `.so` artifacts.
 *
 * Uses `LIGHT_PROTOCOL_PROGRAMS_DIR` when set, otherwise the CLI `bin/` bundle.
 */
export function programsDirPath(): string {
  return (
    process.env[LIGHT_PROTOCOL_PROGRAMS_DIR_ENV] ||
    path.resolve(__dirname, BASE_PATH)
  );
}

/** Local path for a named program artifact. */
export function programFilePath(programName: string): string {
  const programsDir = process.env[LIGHT_PROTOCOL_PROGRAMS_DIR_ENV];
  if (programsDir) {
    return path.join(programsDir, programName);
  }
  return path.resolve(__dirname, path.join(BASE_PATH, programName));
}
