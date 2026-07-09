import * as fs from "fs";
import * as os from "os";
import path from "path";
import { assert, expect } from "chai";
import "mocha";

import { getSolanaArgs } from "../../src/utils";
import {
  buildSurfnetSetAccountRpcBody,
  readU64JsonField,
  u64JsonLiteral,
} from "../../src/utils/surfpoolBootstrap";
import { getSurfpoolArgs, surfpoolWsPort } from "../../src/utils/surfpoolArgs";
import {
  surfpoolNeedsParentSlotPatch,
} from "../../src/utils/surfpoolInstall";

describe("Init test env utils", () => {
  let tempdir: string;

  before(async () => {
    // Ensure that programs (as .so files) are going to be downloaded to a
    // temporary directory.
    tempdir = path.join(os.tmpdir(), "light-protocol-programs");
    fs.mkdirSync(tempdir, { recursive: true });
    process.env.LIGHT_PROTOCOL_PROGRAMS_DIR = tempdir;
  });

  after(async () => {
    fs.rmSync(tempdir, { force: true, recursive: true });
  });

  it("Download program files, prepare arguments", async () => {
    const solanaArgs = await getSolanaArgs({ downloadBinaries: false });

    const splNoopPath = path.join(tempdir, "spl_noop.so");
    expect(solanaArgs).to.contain(splNoopPath);
    assert.isTrue(fs.existsSync(splNoopPath));

    // TODO: add programs after they are ready
  });

  it("preserves u64::MAX rentEpoch without IEEE-754 corruption", () => {
    const text = `{
      "pubkey": "test",
      "account": {
        "lamports": 1000000,
        "owner": "11111111111111111111111111111111",
        "executable": false,
        "rentEpoch": 18446744073709551615
      }
    }`;
    assert.equal(readU64JsonField(text, "rentEpoch"), "18446744073709551615");
    assert.equal(u64JsonLiteral("18446744073709551615"), "18446744073709551615");
    assert.equal(u64JsonLiteral("1000000"), "1000000");
  });

  it("builds surfnet_setAccount JSON with precise u64 literals", () => {
    const body = buildSurfnetSetAccountRpcBody("Pubkey1111111111111111111111111111111", {
      lamports: "1000000",
      owner: "11111111111111111111111111111111",
      executable: false,
      rentEpoch: "18446744073709551615",
    });
    expect(body).to.include('"rentEpoch":18446744073709551615');
    expect(body).not.to.include("1.844674407370955");
  });

  it("forwards surfpool validator args and parses ws port", () => {
    const args = getSurfpoolArgs({
      rpcPort: 4899,
      gossipHost: "0.0.0.0",
      validatorArgs: "--block-production-mode clock --ws-port 8900",
    });
    expect(args).to.include("--features-all");
    expect(args).to.include("--ws-port");
    expect(args).to.include("8900");
    assert.equal(surfpoolWsPort("--ws-port 8900", 4899), 8900);
    assert.equal(surfpoolWsPort(undefined, 4899), 4900);
  });

  it("ships surfpool parent-slot patch for 1.4.0", () => {
    assert.isTrue(surfpoolNeedsParentSlotPatch());
    const patchPath = path.resolve(
      __dirname,
      "../../patches/surfpool-parent-slot.patch",
    );
    assert.isTrue(fs.existsSync(patchPath));
    const patch = fs.readFileSync(patchPath, "utf-8");
    expect(patch).to.include("parent_slot: slot.saturating_sub(1)");
  });
});
