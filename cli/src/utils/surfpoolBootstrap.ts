import fs from "fs";
import path from "path";
import { downloadBinIfNotExists } from "../psp-utils";
import { programFilePath, programsDirPath } from "./programPaths";
import {
  LIGHT_SYSTEM_PROGRAM_ID,
  SYSTEM_PROGRAMS,
} from "./systemPrograms";

const WRITE_PROGRAM_CHUNK_BYTES = 8192;

export type SurfpoolBootstrapOptions = {
  skipSystemAccounts?: boolean;
  additionalPrograms?: { address: string; path: string }[];
  upgradeablePrograms?: {
    address: string;
    path: string;
    upgradeAuthority: string;
  }[];
  additionalAccountDirs?: string[];
  downloadBinaries?: boolean;
};

type RpcAccountWire = {
  lamports: string;
  owner: string;
  executable: boolean;
  rentEpoch: string;
  data?: string;
};

/**
 * Read a decimal u64 field from account fixture JSON.
 *
 * `JSON.parse` cannot represent values like `rentEpoch: 18446744073709551615`
 * (u64::MAX) without IEEE-754 corruption, so numeric fields are extracted from
 * the raw file text before parsing the rest of the document.
 */
export function readU64JsonField(text: string, field: string): string {
  const re = new RegExp(`"${field}"\\s*:\\s*(\\d+)`);
  const match = text.match(re);
  return match?.[1] ?? "0";
}

/** Decimal digits safe to embed as a JSON number literal (no JS Number round-trip). */
export function u64JsonLiteral(decimal: string): string {
  if (!/^\d+$/.test(decimal)) {
    throw new Error(`invalid u64 decimal: ${decimal}`);
  }
  return decimal;
}

/** Build a JSON-RPC body for surfnet_setAccount with precise u64 fields. */
export function buildSurfnetSetAccountRpcBody(
  pubkey: string,
  account: RpcAccountWire,
): string {
  const fields = [
    `"lamports":${u64JsonLiteral(account.lamports)}`,
    `"owner":${JSON.stringify(account.owner)}`,
    `"executable":${account.executable}`,
    `"rentEpoch":${u64JsonLiteral(account.rentEpoch)}`,
  ];
  if (account.data !== undefined) {
    fields.push(`"data":${JSON.stringify(account.data)}`);
  }
  return `{"jsonrpc":"2.0","id":1,"method":"surfnet_setAccount","params":[${JSON.stringify(pubkey)},{${fields.join(",")}}]}`;
}

async function rpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[],
): Promise<unknown> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const doc = (await res.json()) as {
    error?: { message?: string };
    result?: unknown;
  };
  if (doc.error) {
    throw new Error(`${method}: ${doc.error.message ?? JSON.stringify(doc.error)}`);
  }
  return doc.result;
}

async function surfnetSetAccount(
  rpcUrl: string,
  pubkey: string,
  account: RpcAccountWire,
): Promise<void> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: buildSurfnetSetAccountRpcBody(pubkey, account),
  });
  const doc = (await res.json()) as {
    error?: { message?: string };
    result?: unknown;
  };
  if (doc.error) {
    throw new Error(
      `surfnet_setAccount: ${doc.error.message ?? JSON.stringify(doc.error)}`,
    );
  }
}

async function ensureProgramArtifact(
  programName: string,
  tag: string,
  downloadBinaries: boolean,
): Promise<string> {
  const dirPath = programsDirPath();
  const localFilePath = programFilePath(programName);
  if (programName === "spl_noop.so" || downloadBinaries) {
    await downloadBinIfNotExists({
      localFilePath,
      dirPath,
      owner: "Lightprotocol",
      repoName: "light-protocol",
      remoteFileName: programName,
      tag,
    });
  }
  return localFilePath;
}

async function writeProgram(
  rpcUrl: string,
  programId: string,
  soPath: string,
): Promise<void> {
  const data = fs.readFileSync(soPath);
  let offset = 0;
  while (offset < data.length) {
    const chunk = data.subarray(offset, offset + WRITE_PROGRAM_CHUNK_BYTES);
    await rpcCall(rpcUrl, "surfnet_writeProgram", [
      programId,
      chunk.toString("hex"),
      offset,
    ]);
    offset += WRITE_PROGRAM_CHUNK_BYTES;
  }
}

async function writeUpgradeableProgram(
  rpcUrl: string,
  programId: string,
  soPath: string,
  upgradeAuthority: string,
): Promise<void> {
  await writeProgram(rpcUrl, programId, soPath);
  await rpcCall(rpcUrl, "surfnet_setProgramAuthority", [
    programId,
    upgradeAuthority,
  ]);
}

async function isSystemProgramLoaded(rpcUrl: string): Promise<boolean> {
  const doc = (await rpcCall(rpcUrl, "getAccountInfo", [
    LIGHT_SYSTEM_PROGRAM_ID,
    { encoding: "base64" },
  ])) as { value?: { executable?: boolean } | null };
  return Boolean(doc?.value?.executable);
}

function accountDataToHex(data: unknown): string | undefined {
  if (data == null) {
    return undefined;
  }
  if (typeof data === "string") {
    return Buffer.from(data, "base64").toString("hex");
  }
  if (Array.isArray(data) && data.length > 0 && typeof data[0] === "string") {
    return Buffer.from(data[0], "base64").toString("hex");
  }
  return undefined;
}

async function loadAccountsFromDir(
  rpcUrl: string,
  accountDir: string,
): Promise<number> {
  if (!fs.existsSync(accountDir)) {
    return 0;
  }
  let count = 0;
  for (const entry of fs.readdirSync(accountDir)) {
    if (!entry.endsWith(".json")) {
      continue;
    }
    const filePath = path.join(accountDir, entry);
    const text = fs.readFileSync(filePath, "utf-8");
    const doc = JSON.parse(text) as {
      pubkey: string;
      account: {
        owner: string;
        executable: boolean;
        data?: unknown;
      };
    };
    const acct = doc.account;
    const wire: RpcAccountWire = {
      lamports: readU64JsonField(text, "lamports"),
      owner: acct.owner,
      executable: acct.executable,
      rentEpoch: readU64JsonField(text, "rentEpoch"),
    };
    const hex = accountDataToHex(acct.data);
    if (hex !== undefined) {
      wire.data = hex;
    }
    await surfnetSetAccount(rpcUrl, doc.pubkey, wire);
    count += 1;
  }
  return count;
}

/**
 * Load Light genesis accounts and BPF programs into a running surfpool instance.
 *
 * Surfpool 1.4 removed `--account-dir` and `--bpf-program`; this mirrors the
 * previous behavior using surfnet cheatcodes once JSON-RPC is available.
 */
export async function bootstrapSurfpoolGenesis(
  rpcUrl: string,
  options: SurfpoolBootstrapOptions = {},
): Promise<void> {
  if (await isSystemProgramLoaded(rpcUrl)) {
    console.log("Light BPF programs already loaded on surfpool");
    return;
  }

  console.log(
    "Bootstrapping surfpool genesis (surfnet_setAccount + surfnet_writeProgram)...",
  );
  await rpcCall(rpcUrl, "surfnet_enableCheatcode", ["all"]);

  if (!options.skipSystemAccounts) {
    const accountsPath = path.resolve(__dirname, "../../accounts");
    const loadedDefault = await loadAccountsFromDir(rpcUrl, accountsPath);
    let loadedExtra = 0;
    for (const dir of options.additionalAccountDirs ?? []) {
      loadedExtra += await loadAccountsFromDir(rpcUrl, path.resolve(dir));
    }
    console.log(
      `Loaded ${loadedDefault + loadedExtra} system accounts into surfpool`,
    );
  }

  const downloadBinaries = options.downloadBinaries ?? true;
  for (const program of SYSTEM_PROGRAMS) {
    const soPath = await ensureProgramArtifact(
      program.name,
      program.tag,
      downloadBinaries,
    );
    await writeProgram(rpcUrl, program.id, soPath);
    console.log(`loaded ${program.name}`);
  }

  for (const program of options.additionalPrograms ?? []) {
    await writeProgram(rpcUrl, program.address, program.path);
    console.log(`loaded additional program ${program.address}`);
  }

  for (const program of options.upgradeablePrograms ?? []) {
    await writeUpgradeableProgram(
      rpcUrl,
      program.address,
      program.path,
      program.upgradeAuthority,
    );
    console.log(`loaded upgradeable program ${program.address}`);
  }

  if (!(await isSystemProgramLoaded(rpcUrl))) {
    throw new Error("Light system program not executable after bootstrap");
  }
  console.log("Surfpool genesis bootstrap complete");
}
