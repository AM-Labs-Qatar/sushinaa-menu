import { createClient } from "@libsql/client";
import { migrate } from "../../scripts/migrate";
import { sadadKeyFingerprint } from "../../src/lib/deploy-env";

export async function migrateTestDb(url: string) {
  return migrate(url, undefined, { appEnv: "local" });
}

export async function markTestDb(
  url: string,
  options: {
    environment?: "production" | "development";
    sadadMode?: "live" | "test" | null;
    sadadKeyFp?: string | null;
    sadadPeerFp?: string | null;
  } = {},
) {
  const client = createClient({ url });
  try {
    await client.execute(
      `INSERT INTO env_marker (id, environment, sadad_mode, sadad_key_fp, sadad_peer_fp)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         environment = excluded.environment,
         sadad_mode = excluded.sadad_mode,
         sadad_key_fp = excluded.sadad_key_fp,
         sadad_peer_fp = excluded.sadad_peer_fp`,
      [
        options.environment ?? "development",
        options.sadadMode ?? null,
        options.sadadKeyFp ?? null,
        options.sadadPeerFp ?? null,
      ],
    );
  } finally {
    client.close();
  }
}

export async function prepareTestDb(
  url: string,
  options: {
    environment?: "production" | "development";
    sadadMode?: "live" | "test" | null;
    sadadKeyFp?: string | null;
    sadadPeerFp?: string | null;
  } = {},
) {
  await migrateTestDb(url);
  await markTestDb(url, options);
}

export async function prepareTestSadadDb(
  url: string,
  secretKey: string,
  peerSecretKey = "peer-key-for-tests",
) {
  await prepareTestDb(url, {
    environment: "development",
    sadadMode: "test",
    sadadKeyFp: sadadKeyFingerprint(secretKey),
    sadadPeerFp: sadadKeyFingerprint(peerSecretKey),
  });
}
