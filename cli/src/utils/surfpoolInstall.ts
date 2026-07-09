import { execSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

import {
  SURFPOOL_PATCH_ID,
  SURFPOOL_RELEASE_TAG,
  SURFPOOL_REPO_NAME,
  SURFPOOL_REPO_OWNER,
  SURFPOOL_VERSION,
} from "./constants";

function cliRoot(): string {
  // dist/utils -> cli/
  return path.resolve(__dirname, "../..");
}

export function getSurfpoolBinDir(): string {
  return path.join(os.homedir(), ".config", "light", "bin");
}

export function getSurfpoolBinaryPath(): string {
  return path.join(getSurfpoolBinDir(), "surfpool");
}

function getSurfpoolPatchMarkerPath(): string {
  return path.join(getSurfpoolBinDir(), ".surfpool-patch-id");
}

export function getInstalledSurfpoolVersion(): string | null {
  const binaryPath = getSurfpoolBinaryPath();
  if (!fs.existsSync(binaryPath)) {
    return null;
  }
  try {
    const output = execSync(`"${binaryPath}" --version`, {
      encoding: "utf-8",
      timeout: 5000,
    }).trim();
    const match = output.match(/(\d+\.\d+\.\d+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function getInstalledSurfpoolPatchId(): string | null {
  const marker = getSurfpoolPatchMarkerPath();
  if (!fs.existsSync(marker)) {
    return null;
  }
  return fs.readFileSync(marker, "utf-8").trim() || null;
}

/** surfpool 1.4.0 stores parent_slot=slot on tx blocks; Photon requires slot-1. */
export function surfpoolNeedsParentSlotPatch(): boolean {
  return SURFPOOL_VERSION === "1.4.0" && Boolean(SURFPOOL_PATCH_ID);
}

function run(cmd: string, cwd?: string): void {
  execSync(cmd, { stdio: "inherit", cwd, env: process.env });
}

function patchFilePath(): string {
  return path.join(cliRoot(), "patches", "surfpool-parent-slot.patch");
}

export async function buildPatchedSurfpoolBinary(): Promise<void> {
  if (!surfpoolNeedsParentSlotPatch()) {
    throw new Error("buildPatchedSurfpoolBinary called but no patch is configured");
  }

  const patchFile = patchFilePath();
  if (!fs.existsSync(patchFile)) {
    throw new Error(`Missing surfpool patch: ${patchFile}`);
  }

  for (const bin of ["git", "cargo"]) {
    try {
      execSync(`command -v ${bin}`, { stdio: "ignore" });
    } catch {
      throw new Error(
        `${bin} is required to build patched surfpool ${SURFPOOL_VERSION} (upstream ${SURFPOOL_RELEASE_TAG} has a parentSlot bug)`,
      );
    }
  }

  const cacheRoot = path.join(
    os.homedir(),
    ".cache",
    "light",
    "surfpool",
    `${SURFPOOL_VERSION}-${SURFPOOL_PATCH_ID}`,
  );
  const srcDir = path.join(cacheRoot, "src");
  const binDir = getSurfpoolBinDir();
  const binPath = getSurfpoolBinaryPath();

  fs.mkdirSync(cacheRoot, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  if (!fs.existsSync(path.join(srcDir, ".git"))) {
    console.log(`Cloning ${SURFPOOL_REPO_OWNER}/${SURFPOOL_REPO_NAME} ${SURFPOOL_RELEASE_TAG}...`);
    run(
      `git clone --depth 1 --branch ${SURFPOOL_RELEASE_TAG} https://github.com/${SURFPOOL_REPO_OWNER}/${SURFPOOL_REPO_NAME}.git "${srcDir}"`,
    );
  } else {
    run(`git fetch --depth 1 origin refs/tags/${SURFPOOL_RELEASE_TAG}:refs/tags/${SURFPOOL_RELEASE_TAG}`, srcDir);
    run(`git checkout -f ${SURFPOOL_RELEASE_TAG}`, srcDir);
  }

  try {
    run(`git apply --check "${patchFile}"`, srcDir);
    run(`git apply "${patchFile}"`, srcDir);
  } catch {
    try {
      run(`git apply --reverse --check "${patchFile}"`, srcDir);
    } catch {
      throw new Error(
        `surfpool patch does not apply to ${SURFPOOL_RELEASE_TAG}; update patches/surfpool-parent-slot.patch`,
      );
    }
  }

  console.log(
    `Building patched surfpool ${SURFPOOL_VERSION} (${SURFPOOL_PATCH_ID}) — first build may take several minutes...`,
  );
  run("cargo build --release -p surfpool-cli", srcDir);

  const built = path.join(srcDir, "target", "release", "surfpool");
  if (!fs.existsSync(built)) {
    throw new Error(`Patched surfpool build missing: ${built}`);
  }

  fs.copyFileSync(built, binPath);
  fs.chmodSync(binPath, 0o755);
  fs.writeFileSync(getSurfpoolPatchMarkerPath(), `${SURFPOOL_PATCH_ID}\n`);

  console.log(`Installed patched surfpool to ${binPath}`);
}
