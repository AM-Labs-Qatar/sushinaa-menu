import { createClient } from "@libsql/client";
import { isValidFingerprint, sadadKeyFingerprint } from "../src/lib/deploy-env";

export class MarkEnvRefused extends Error {}

export type MarkEnvOptions = {
  url: string;
  authToken?: string;
  appEnv: string | undefined;
  secretKey: string | undefined;
  peerFp?: string;
  sadadModeEnv?: string;
};

export type MarkEnvResult = {
  environment: "production" | "development";
  sadadMode: "live" | "test";
  keyFp: string;
  peerFp: string | null;
};

export async function markEnv(options: MarkEnvOptions): Promise<MarkEnvResult> {
  const appEnv = options.appEnv?.trim().toLowerCase() ?? "";
  if (appEnv !== "prod" && appEnv !== "dev") {
    throw new MarkEnvRefused(
      "db:mark-env requires APP_ENV=prod or APP_ENV=dev.",
    );
  }
  const targetEnvironment = appEnv === "prod" ? "production" : "development";
  const targetSadadMode = appEnv === "prod" ? "live" : "test";

  const sadadModeEnv = options.sadadModeEnv?.trim().toLowerCase();
  if (sadadModeEnv && sadadModeEnv !== targetSadadMode) {
    throw new MarkEnvRefused(
      `SADAD_MODE must be ${targetSadadMode} for APP_ENV=${appEnv}.`,
    );
  }

  const trimmedKey = options.secretKey?.trim() ?? "";
  if (!trimmedKey) {
    throw new MarkEnvRefused("SADAD_SECRET_KEY is required.");
  }
  const keyFp = sadadKeyFingerprint(trimmedKey);

  let peerFpInput: string | undefined;
  if (options.peerFp !== undefined) {
    const normalized = options.peerFp.trim().toLowerCase();
    if (!isValidFingerprint(normalized)) {
      throw new MarkEnvRefused(
        "SADAD_PEER_FP_INVALID: --peer-fp must be 64 lowercase hex characters.",
      );
    }
    peerFpInput = normalized;
  }

  const client = createClient({
    url: options.url,
    authToken: options.authToken,
  });
  try {
    let existing: Record<string, unknown> | undefined;
    try {
      const result = await client.execute(
        "SELECT environment, sadad_mode, sadad_key_fp, sadad_peer_fp FROM env_marker WHERE id = 1",
      );
      existing = result.rows[0] as Record<string, unknown> | undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no such table|no such column/i.test(message)) {
        throw new MarkEnvRefused("Run db:migrate (0024) before db:mark-env.");
      }
      throw error;
    }

    if (existing) {
      if (String(existing.environment) !== targetEnvironment) {
        throw new MarkEnvRefused(
          "Refusing to overwrite a different environment marker.",
        );
      }
      if (
        existing.sadad_mode != null &&
        String(existing.sadad_mode) !== targetSadadMode
      ) {
        throw new MarkEnvRefused(
          "Refusing to overwrite a different sadad_mode.",
        );
      }
    }

    const existingPeerFp =
      existing?.sadad_peer_fp != null &&
      String(existing.sadad_peer_fp).trim() !== ""
        ? String(existing.sadad_peer_fp).trim()
        : null;
    const nextPeerFp = peerFpInput ?? existingPeerFp;
    if (nextPeerFp !== null && nextPeerFp === keyFp) {
      throw new MarkEnvRefused(
        "SADAD_KEY_FINGERPRINT_COLLISION: sadad_key_fp and sadad_peer_fp must differ.",
      );
    }

    await client.execute({
      sql: `INSERT INTO env_marker (id, environment, sadad_mode, sadad_key_fp, sadad_peer_fp)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          sadad_mode = excluded.sadad_mode,
          sadad_key_fp = excluded.sadad_key_fp,
          sadad_peer_fp = COALESCE(excluded.sadad_peer_fp, env_marker.sadad_peer_fp)`,
      args: [targetEnvironment, targetSadadMode, keyFp, nextPeerFp],
    });

    return {
      environment: targetEnvironment,
      sadadMode: targetSadadMode,
      keyFp,
      peerFp: nextPeerFp,
    };
  } finally {
    client.close();
  }
}

function readArg(argv: string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === flag) {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new MarkEnvRefused(`Missing value for ${flag}.`);
      }
      return next;
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const rawAppEnv = process.env.APP_ENV?.trim();
  if (argv.includes("--vercel-build")) {
    if (process.env.VERCEL !== "1") return;
    const normalizedEnv = rawAppEnv?.toLowerCase();
    if (normalizedEnv !== "prod" && normalizedEnv !== "dev") return;
    if (!process.env.SADAD_SECRET_KEY?.trim()) return;
  }
  const envArg = readArg(argv, "--env");
  if (envArg && rawAppEnv && envArg.toLowerCase() !== rawAppEnv.toLowerCase()) {
    throw new MarkEnvRefused("CLI --env disagrees with APP_ENV.");
  }
  const url = process.env.CMS_DATABASE_URL || "file:./data/menu.db";
  const result = await markEnv({
    url,
    authToken: process.env.CMS_DATABASE_AUTH_TOKEN,
    appEnv: rawAppEnv || envArg,
    secretKey: process.env.SADAD_SECRET_KEY,
    peerFp: readArg(argv, "--peer-fp"),
    sadadModeEnv: process.env.SADAD_MODE,
  });
  process.stdout.write(
    `environment=${result.environment} sadad_mode=${result.sadadMode} sadad_key_fp=${result.keyFp} peer_fp_set=${Boolean(result.peerFp)}\n`,
  );
}

const invoked =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (invoked) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "mark-env failed."}\n`,
    );
    process.exitCode = 1;
  });
}
