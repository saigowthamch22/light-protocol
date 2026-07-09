/**
 * Surfpool 1.4+ CLI arguments. Genesis accounts/programs are loaded post-start
 * via surfnet cheatcodes (see surfpoolBootstrap.ts); only runtime flags remain.
 */

/** Parse `--ws-port <n>` forwarded through `--validator-args`. Defaults to rpcPort + 1. */
export function surfpoolWsPort(
  validatorArgs: string | undefined,
  rpcPort: number,
): number {
  if (validatorArgs) {
    const tokens = validatorArgs.split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length - 1; i++) {
      if (tokens[i] === "--ws-port") {
        const parsed = parseInt(tokens[i + 1], 10);
        if (!Number.isNaN(parsed)) {
          return parsed;
        }
      }
    }
  }
  return rpcPort + 1;
}

export function getSurfpoolArgs({
  rpcPort,
  gossipHost,
  validatorArgs,
}: {
  rpcPort?: number;
  gossipHost?: string;
  validatorArgs?: string;
}): string[] {
  const args = ["start", "--offline", "--no-tui", "--no-deploy", "--no-studio"];
  args.push("--port", String(rpcPort));
  args.push("--host", String(gossipHost));
  // SBPF v3 loader and related surfpool features (required for current Light programs).
  args.push("--features-all");

  if (validatorArgs) {
    args.push(...validatorArgs.split(/\s+/).filter(Boolean));
  }

  return args;
}
