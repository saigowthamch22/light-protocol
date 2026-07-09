import { getConfig, getPayer, setAnchorProvider, setConfig } from "./utils";
import { bootstrapSurfpoolGenesis } from "./surfpoolBootstrap";
import { getSurfpoolArgs, surfpoolWsPort } from "./surfpoolArgs";
import { programFilePath, programsDirPath } from "./programPaths";
import { SYSTEM_PROGRAMS } from "./systemPrograms";
import {
  SURFPOOL_PATCH_ID,
  SURFPOOL_RELEASE_TAG,
  SURFPOOL_REPO_NAME,
  SURFPOOL_REPO_OWNER,
  SURFPOOL_VERSION,
} from "./constants";
import {
  buildPatchedSurfpoolBinary,
  getInstalledSurfpoolPatchId,
  getInstalledSurfpoolVersion,
  getSurfpoolBinDir,
  getSurfpoolBinaryPath,
  surfpoolNeedsParentSlotPatch,
} from "./surfpoolInstall";
import fs from "fs";
import path from "path";
import os from "os";
import { downloadBinIfNotExists } from "../psp-utils";
import {
  confirmRpcReadiness,
  confirmServerStability,
  killProcess,
  killProcessByPort,
  spawnBinary,
  waitForServers,
} from "./process";
import { killProver, startProver } from "./processProverServer";
import { killIndexer, startIndexer } from "./processPhotonIndexer";
import {
  killForester,
  startForester,
  getPayerForForester,
} from "./processForester";
import { Connection, PublicKey } from "@solana/web3.js";
import { execSync } from "child_process";

export { SYSTEM_PROGRAMS } from "./systemPrograms";
export { programFilePath, programsDirPath } from "./programPaths";
export { getSurfpoolArgs } from "./surfpoolArgs";

// Programs to clone from devnet/mainnet (the three core Light programs)
const PROGRAMS_TO_CLONE = [
  "Lighton6oQpVkeewmo2mcPTQQp7kYHr4fWpAgJyEmDX", // Light Registry
  "SySTEM1eSU2p4BGQfQpimFEWWSC1XDFeun3Nqzz3rT7", // Light System Program
  "compr6CUsB5m2jS4Y3831ztGSTnDpnKJTKS95d64XVq", // Account Compression
];

// Known Light Registry accounts to clone (excludes forester/epoch accounts)
// These are the core config accounts needed for protocol operation
const REGISTRY_ACCOUNTS_TO_CLONE = [
  "CuEtcKkkbTn6qy2qxqDswq5U2ADsqoipYDAYfRvxPjcp", // governance_authority_pda (ProtocolConfigPda)
  "8gH9tmziWsS8Wc4fnoN5ax3jsSumNYoRDuSBvmH2GMH8", // config_counter_pda
  "35hkDgaAKwMCaxRz2ocSZ6NaUrtKkyNqU6c4RV3tYJRh", // registered_program_pda
  "DumMsyvkaGJG4QnQ1BhTgvoRMXsgGxfpKDUCr22Xqu4w", // registered_registry_program_pda
  "24rt4RgeyjUCWGS2eF7L7gyNMuz6JWdqYpAvb1KRoHxs", // group_pda
];

/**
 * Fetches account public keys owned by a program from a given cluster.
 * For Light Registry, returns known config accounts (skips forester/epoch accounts).
 */
async function getProgramOwnedAccounts(
  programId: string,
  rpcUrl: string,
): Promise<string[]> {
  const isRegistry =
    programId === "Lighton6oQpVkeewmo2mcPTQQp7kYHr4fWpAgJyEmDX";

  if (isRegistry) {
    // Return known registry accounts instead of fetching all (too slow due to 88k+ forester accounts)
    return REGISTRY_ACCOUNTS_TO_CLONE;
  } else {
    // For other programs, fetch all accounts
    const connection = new Connection(rpcUrl);
    const accounts = await connection.getProgramAccounts(
      new PublicKey(programId),
      { dataSlice: { offset: 0, length: 0 } },
    );
    return accounts.map((acc) => acc.pubkey.toBase58());
  }
}

export async function stopTestEnv(options: {
  indexer: boolean;
  prover: boolean;
  forester?: boolean;
}) {
  const processesToKill = [
    { name: "forester", condition: options.forester ?? false, killFunction: killForester },
    { name: "photon", condition: options.indexer, killFunction: killIndexer },
    { name: "prover", condition: options.prover, killFunction: killProver },
    {
      name: "test-validator",
      condition: true,
      killFunction: killTestValidator,
    },
  ];
  const killPromises = processesToKill
    .filter((process) => process.condition)
    .map(async (process) => {
      try {
        if (process.killFunction) {
          await process.killFunction();
        }
        console.log(`${process.name} stopped successfully.`);
      } catch (error) {
        console.error(`Failed to stop ${process.name}:`, error);
      }
    });

  await Promise.all(killPromises);

  console.log("All specified processes and validator stopped.");
}

export async function initTestEnv({
  additionalPrograms,
  upgradeablePrograms,
  skipSystemAccounts,
  indexer = true,
  prover = true,
  forester = false,
  rpcPort = 8899,
  indexerPort = 8784,
  proverPort = 3001,
  foresterPort = 8080,
  gossipHost = "127.0.0.1",
  checkPhotonVersion = true,
  photonDatabaseUrl,
  limitLedgerSize,
  geyserConfig,
  validatorArgs,
  cloneNetwork,
  verbose,
  skipReset,
  useSurfpool,
  lightPdaPrograms,
  additionalAccountDirs,
}: {
  additionalPrograms?: { address: string; path: string }[];
  upgradeablePrograms?: {
    address: string;
    path: string;
    upgradeAuthority: string;
  }[];
  skipSystemAccounts?: boolean;
  indexer: boolean;
  prover: boolean;
  forester?: boolean;
  rpcPort?: number;
  indexerPort?: number;
  proverPort?: number;
  foresterPort?: number;
  gossipHost?: string;
  checkPhotonVersion?: boolean;
  photonDatabaseUrl?: string;
  limitLedgerSize?: number;
  validatorArgs?: string;
  geyserConfig?: string;
  cloneNetwork?: "devnet" | "mainnet";
  verbose?: boolean;
  skipReset?: boolean;
  useSurfpool?: boolean;
  lightPdaPrograms?: string[];
  additionalAccountDirs?: string[];
}) {
  if (useSurfpool) {
    // For surfpool we can await startTestValidator because spawnBinary returns
    // immediately (surfpool starts in ~30ms). For solana-test-validator we must
    // NOT await because the validator is a long-running process.
    await startTestValidator({
      additionalPrograms,
      upgradeablePrograms,
      skipSystemAccounts,
      limitLedgerSize,
      rpcPort,
      gossipHost,
      validatorArgs,
      geyserConfig,
      cloneNetwork,
      verbose,
      skipReset,
      useSurfpool,
      additionalAccountDirs,
    });
  } else {
    // We cannot await this promise directly because it will hang the process
    startTestValidator({
      additionalPrograms,
      upgradeablePrograms,
      skipSystemAccounts,
      limitLedgerSize,
      rpcPort,
      gossipHost,
      validatorArgs,
      geyserConfig,
      cloneNetwork,
      verbose,
      skipReset,
      useSurfpool,
      additionalAccountDirs,
    });
    await waitForServers([{ port: rpcPort, path: "/health" }]);
    await confirmServerStability(`http://127.0.0.1:${rpcPort}/health`);
    await confirmRpcReadiness(`http://127.0.0.1:${rpcPort}`);
  }

  if (prover) {
    const config = getConfig();
    config.proverUrl = `http://127.0.0.1:${proverPort}`;
    setConfig(config);
    try {
      await startProver(proverPort);
    } catch (error) {
      console.error("Failed to start prover:", error);
      throw error;
    }
  }

  if (indexer) {
    const config = getConfig();
    config.indexerUrl = `http://127.0.0.1:${indexerPort}`;
    setConfig(config);
    const proverUrlForIndexer = prover
      ? `http://127.0.0.1:${proverPort}`
      : undefined;

    // Start Photon from the current chain tip (not getFirstAvailableBlock, which
    // can lag behind surfpool's live slot and stall indexing).
    let startSlot: number | undefined;
    if (useSurfpool) {
      const conn = new Connection(`http://127.0.0.1:${rpcPort}`);
      startSlot = await conn.getSlot();
    }

    await startIndexer(
      `http://127.0.0.1:${rpcPort}`,
      indexerPort,
      checkPhotonVersion,
      photonDatabaseUrl,
      proverUrlForIndexer,
      startSlot,
    );
  }

  if (forester) {
    if (!prover) {
      throw new Error("Forester requires prover to be running");
    }
    try {
      const payer = getPayerForForester();
      // `--skip-indexer` may defer Photon; forester only needs the URL at runtime.
      const wsPort = surfpoolWsPort(validatorArgs, rpcPort ?? 8899);
      await startForester({
        rpcUrl: `http://127.0.0.1:${rpcPort}`,
        wsRpcUrl: `ws://127.0.0.1:${wsPort}`,
        indexerUrl: `http://127.0.0.1:${indexerPort}`,
        proverUrl: `http://127.0.0.1:${proverPort}`,
        payer,
        foresterPort,
        lightPdaPrograms,
      });
    } catch (error) {
      console.error("Failed to start forester:", error);
      throw error;
    }
  }
}

export async function initTestEnvIfNeeded({
  additionalPrograms,
  skipSystemAccounts,
  indexer = false,
  prover = false,
  geyserConfig,
  validatorArgs,
}: {
  additionalPrograms?: { address: string; path: string }[];
  skipSystemAccounts?: boolean;
  indexer?: boolean;
  prover?: boolean;
  geyserConfig?: string;
  validatorArgs?: string;
} = {}) {
  try {
    const anchorProvider = await setAnchorProvider();
    // this request will fail if there is no local test validator running
    const payer = await getPayer();
    await anchorProvider.connection.getBalance(payer.publicKey);
  } catch (error) {
    // launch local test validator and initialize test environment
    await initTestEnv({
      additionalPrograms,
      skipSystemAccounts,
      indexer,
      prover,
      geyserConfig,
      validatorArgs,
    });
  }
}

export async function getSolanaArgs({
  additionalPrograms,
  upgradeablePrograms,
  skipSystemAccounts,
  limitLedgerSize,
  rpcPort,
  gossipHost,
  downloadBinaries = true,
  cloneNetwork,
  verbose = false,
  skipReset = false,
}: {
  additionalPrograms?: { address: string; path: string }[];
  upgradeablePrograms?: {
    address: string;
    path: string;
    upgradeAuthority: string;
  }[];
  skipSystemAccounts?: boolean;
  limitLedgerSize?: number;
  rpcPort?: number;
  gossipHost?: string;
  downloadBinaries?: boolean;
  cloneNetwork?: "devnet" | "mainnet";
  verbose?: boolean;
  skipReset?: boolean;
}): Promise<Array<string>> {
  const dirPath = programsDirPath();

  const solanaArgs = [
    `--limit-ledger-size=${limitLedgerSize}`,
    `--rpc-port=${rpcPort}`,
    `--bind-address=${gossipHost}`,
    "--quiet",
  ];

  if (!skipReset) {
    solanaArgs.unshift("--reset");
  }

  // Add cluster URL if cloning from a network
  if (cloneNetwork) {
    const clusterUrl = cloneNetwork === "devnet" ? "devnet" : "mainnet-beta";
    solanaArgs.push("--url", clusterUrl);
  }

  // Process system programs
  for (const program of SYSTEM_PROGRAMS) {
    const shouldClone = cloneNetwork && PROGRAMS_TO_CLONE.includes(program.id);

    if (shouldClone) {
      // Clone program from network
      solanaArgs.push("--clone-upgradeable-program", program.id);
    } else {
      // Load program from local binary
      const localFilePath = programFilePath(program.name);
      if (program.name === "spl_noop.so" || downloadBinaries) {
        await downloadBinIfNotExists({
          localFilePath,
          dirPath,
          owner: "Lightprotocol",
          repoName: "light-protocol",
          remoteFileName: program.name,
          tag: program.tag,
        });
      }
      solanaArgs.push("--bpf-program", program.id, localFilePath);
    }
  }

  // Clone all accounts owned by the programs being cloned
  if (cloneNetwork) {
    const rpcUrl =
      cloneNetwork === "devnet"
        ? "https://api.devnet.solana.com"
        : "https://api.mainnet-beta.solana.com";

    for (const programId of PROGRAMS_TO_CLONE) {
      if (verbose) {
        console.log(`Fetching accounts owned by ${programId}...`);
      }
      const accounts = await getProgramOwnedAccounts(programId, rpcUrl);
      if (verbose) {
        console.log(`Found ${accounts.length} accounts`);
      }
      for (const account of accounts) {
        solanaArgs.push("--maybe-clone", account);
      }
    }
  }

  // Add additional user-provided programs (always loaded locally)
  if (additionalPrograms) {
    for (const program of additionalPrograms) {
      solanaArgs.push("--bpf-program", program.address, program.path);
    }
  }

  // Add upgradeable programs (with upgrade authority)
  if (upgradeablePrograms) {
    for (const program of upgradeablePrograms) {
      solanaArgs.push(
        "--upgradeable-program",
        program.address,
        program.path,
        program.upgradeAuthority,
      );
    }
  }

  // Load local system accounts only if not cloning from network
  if (!skipSystemAccounts && !cloneNetwork) {
    const accountsRelPath = "../../accounts";
    const accountsPath = path.resolve(__dirname, accountsRelPath);
    solanaArgs.push("--account-dir", accountsPath);
  }

  return solanaArgs;
}

function getSurfpoolAssetName(): string {
  const platform = process.platform; // "darwin" | "linux"
  const arch = process.arch; // "arm64" | "x64"
  return `surfpool-${platform}-${arch}.tar.gz`;
}

async function downloadSurfpoolBinary(): Promise<void> {
  const binPath = getSurfpoolBinaryPath();
  const dirPath = getSurfpoolBinDir();
  const assetName = getSurfpoolAssetName();

  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }

  // Remove existing binary so downloadBinIfNotExists actually downloads
  if (fs.existsSync(binPath)) {
    fs.unlinkSync(binPath);
  }

  await downloadBinIfNotExists({
    localFilePath: binPath,
    dirPath,
    owner: SURFPOOL_REPO_OWNER,
    repoName: SURFPOOL_REPO_NAME,
    remoteFileName: assetName,
    tag: SURFPOOL_RELEASE_TAG,
  });
}

async function ensureSurfpoolBinary(): Promise<string> {
  const binPath = getSurfpoolBinaryPath();
  const installedVersion = getInstalledSurfpoolVersion();
  const installedPatchId = getInstalledSurfpoolPatchId();

  if (surfpoolNeedsParentSlotPatch()) {
    if (
      installedVersion === SURFPOOL_VERSION &&
      installedPatchId === SURFPOOL_PATCH_ID
    ) {
      return binPath;
    }
    await buildPatchedSurfpoolBinary();
    return binPath;
  }

  if (installedVersion === SURFPOOL_VERSION) {
    return binPath;
  }

  if (installedVersion) {
    console.log(
      `Surfpool version mismatch. Expected: ${SURFPOOL_VERSION}, Found: ${installedVersion}. Downloading correct version...`,
    );
  } else if (fs.existsSync(binPath)) {
    console.log(
      "Surfpool binary found but version could not be determined. Downloading latest version...",
    );
  }

  await downloadSurfpoolBinary();
  return binPath;
}

export async function startTestValidator({
  additionalPrograms,
  upgradeablePrograms,
  skipSystemAccounts,
  limitLedgerSize,
  rpcPort,
  gossipHost,
  validatorArgs,
  geyserConfig,
  cloneNetwork,
  verbose,
  skipReset,
  useSurfpool,
  additionalAccountDirs,
}: {
  additionalPrograms?: { address: string; path: string }[];
  upgradeablePrograms?: {
    address: string;
    path: string;
    upgradeAuthority: string;
  }[];
  skipSystemAccounts?: boolean;
  limitLedgerSize?: number;
  rpcPort?: number;
  gossipHost?: string;
  validatorArgs?: string;
  geyserConfig?: string;
  cloneNetwork?: "devnet" | "mainnet";
  verbose?: boolean;
  skipReset?: boolean;
  useSurfpool?: boolean;
  additionalAccountDirs?: string[];
}) {
  if (useSurfpool) {
    const command = await ensureSurfpoolBinary();
    const surfpoolArgs = getSurfpoolArgs({
      rpcPort,
      gossipHost,
      validatorArgs,
    });

    await killTestValidator(rpcPort);
    await new Promise((r) => setTimeout(r, 1000));

    console.log("Starting surfpool...");
    spawnBinary(command, surfpoolArgs, process.env);
    await confirmRpcReadiness(`http://127.0.0.1:${rpcPort}`);
    await bootstrapSurfpoolGenesis(`http://127.0.0.1:${rpcPort}`, {
      skipSystemAccounts,
      additionalPrograms,
      upgradeablePrograms,
      additionalAccountDirs,
    });
  } else {
    const command = "solana-test-validator";
    const solanaArgs = await getSolanaArgs({
      additionalPrograms,
      upgradeablePrograms,
      skipSystemAccounts,
      limitLedgerSize,
      rpcPort,
      gossipHost,
      cloneNetwork,
      verbose,
      skipReset,
    });

    await killTestValidator(rpcPort);

    await new Promise((r) => setTimeout(r, 1000));

    // Add geyser config if provided
    if (geyserConfig) {
      solanaArgs.push("--geyser-plugin-config", geyserConfig);
    }

    // Add custom validator args last
    if (validatorArgs) {
      solanaArgs.push(...validatorArgs.split(" "));
    }
    console.log("Starting test validator...");
    // Use spawnBinary instead of executeCommand to properly detach the process.
    // This ensures the validator survives when the CLI exits (executeCommand uses
    // piped stdio which causes SIGPIPE when parent exits).
    // Pass process.env directly to maintain same env behavior as before.
    spawnBinary(command, solanaArgs, process.env);
  }
}

export async function killTestValidator(rpcPort: number = 8899) {
  await killProcess("solana-test-validator");
  await killProcess("surfpool");

  // Fallback: kill anything still listening on the RPC port.
  // find-process name matching can miss processes depending on platform
  // and how the binary path appears in the process table.
  try {
    await killProcessByPort(rpcPort);
  } catch {
    // No process listening on the port, nothing to do.
  }
}
