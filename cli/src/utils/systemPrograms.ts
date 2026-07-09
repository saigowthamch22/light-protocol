import {
  LIGHT_ACCOUNT_COMPRESSION_TAG,
  LIGHT_COMPRESSED_TOKEN_TAG,
  LIGHT_REGISTRY_TAG,
  LIGHT_SYSTEM_PROGRAM_TAG,
  SPL_NOOP_PROGRAM_TAG,
} from "./constants";

/** Light system program used to detect whether surfpool genesis bootstrap ran. */
export const LIGHT_SYSTEM_PROGRAM_ID =
  "SySTEM1eSU2p4BGQfQpimFEWWSC1XDFeun3Nqzz3rT7";

export type SystemProgram = {
  id: string;
  name: string;
  tag: string;
};

/** BPF programs loaded into local test validators (solana-test-validator and surfpool). */
export const SYSTEM_PROGRAMS: SystemProgram[] = [
  {
    id: "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV",
    name: "spl_noop.so",
    tag: SPL_NOOP_PROGRAM_TAG,
  },
  {
    id: LIGHT_SYSTEM_PROGRAM_ID,
    name: "light_system_program_pinocchio.so",
    tag: LIGHT_SYSTEM_PROGRAM_TAG,
  },
  {
    id: "cTokenmWW8bLPjZEBAUgYy3zKxQZW6VKi7bqNFEVv3m",
    name: "light_compressed_token.so",
    tag: LIGHT_COMPRESSED_TOKEN_TAG,
  },
  {
    id: "compr6CUsB5m2jS4Y3831ztGSTnDpnKJTKS95d64XVq",
    name: "account_compression.so",
    tag: LIGHT_ACCOUNT_COMPRESSION_TAG,
  },
  {
    id: "Lighton6oQpVkeewmo2mcPTQQp7kYHr4fWpAgJyEmDX",
    name: "light_registry.so",
    tag: LIGHT_REGISTRY_TAG,
  },
];
