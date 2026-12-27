import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FORBIDDEN = /\b(DROP|RENAME)\b/i;
const ALLOWED_DROP_INDEX =
  /^\s*DROP\s+INDEX\s+IF\s+EXISTS\s+[A-Za-z_][A-Za-z0-9_]*\s*;\s*--\s*allow-drop-index\s+\S.*$/i;
const ALLOWED_DROP_COLUMN =
  /^\s*ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+DROP\s+COLUMN\s+[A-Za-z_][A-Za-z0-9_]*\s*;\s*--\s*allow-drop-column\s+\S.*$/i;
const SRC_DDL =
  /\b(?:CREATE|ALTER|DROP)\s+(?:TEMP(?:ORARY)?\s+|UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b/i;
const SRC_EXT = /\.(?:ts|tsx|js|mjs|cjs)$/;

export function migrationViolations(sql: string): string[] {
  return sql.split(/\r?\n/).flatMap((line, index) => {
    if (!FORBIDDEN.test(line)) return [];
    if (ALLOWED_DROP_INDEX.test(line) || ALLOWED_DROP_COLUMN.test(line))
      return [];
    return [`line ${index + 1}: ${line.trim()}`];
  });
}

export function checkMigrationDir(dir: string) {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const failures: string[] = [];
  for (const name of files) {
    const hits = migrationViolations(readFileSync(join(dir, name), "utf8"));
    for (const hit of hits) failures.push(`${name}: ${hit}`);
  }
  return failures;
}

export function srcDdlViolations(file: string, content: string): string[] {
  return content
    .split(/\r?\n/)
    .flatMap((line, index) =>
      SRC_DDL.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : [],
    );
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (SRC_EXT.test(entry.name)) out.push(full);
  }
  return out.sort();
}

export function checkSrcNoDdl(srcDir: string) {
  const failures: string[] = [];
  for (const file of walkSourceFiles(srcDir)) {
    const rel = file.startsWith(`${srcDir}/`)
      ? `src/${file.slice(srcDir.length + 1)}`
      : file;
    const hits = srcDdlViolations(rel, readFileSync(file, "utf8"));
    for (const hit of hits) failures.push(hit);
  }
  return failures;
}

const invoked =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (invoked) {
  const failures = [
    ...checkMigrationDir(join(process.cwd(), "db/migrations")),
    ...checkSrcNoDdl(join(process.cwd(), "src")),
  ];
  if (failures.length) {
    process.stderr.write(`${failures.join("\n")}\n`);
    process.exitCode = 1;
  }
}
