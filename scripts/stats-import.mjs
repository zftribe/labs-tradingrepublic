// node scripts/stats-import.mjs <private-file> --dry-run | --apply
// UTF-8 JSON array of Manila daily totals, e.g. [{"day":"2024-02-29","views":3,"visitors":2}].
// Add a slug for post rows alongside site totals. Run --dry-run before --apply.
// Visitors are required for every row. Dry run validates locally. Only the database can
// check the native cutoff and claim the single import, in the same transaction.
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

class ImportError extends Error {}

export function validateDays(rows, now = new Date()) {
  if (!Array.isArray(rows) || !rows.length) throw new ImportError("Expected a nonempty array of daily totals.");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Manila" }).format(now);
  const seen = new Set();
  return rows.map((row, i) => {
    const { day, views, slug, visitors } = row ?? {};
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        day < "2020-01-01" || day >= today || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0, 10) !== day || seen.has(day + "/" + (slug ?? "")) ||
        (slug !== undefined && (typeof slug !== "string" || !/^[a-zA-Z0-9_-]+$/.test(slug))) ||
        !Number.isInteger(views) || views < 0 || views > 2147483647 ||
        !Number.isInteger(visitors) || visitors < 0 || visitors > views ||
        Object.keys(row).some(key => !["day", "views", "visitors", "slug"].includes(key))) {
      throw new ImportError(`Invalid or duplicate daily total at row ${i + 1}.`);
    }
    seen.add(day + "/" + (slug ?? ""));
    return slug === undefined ? { day, views, visitors } : { day, views, visitors, slug };
  });
}

async function serviceClient() {
  const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
  if (!url || !key) throw new ImportError("Missing Supabase service configuration.");
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function run(args, connect = serviceClient) {
  const [file, mode] = args;
  if (args.length !== 2 || !file || !["--dry-run", "--apply"].includes(mode)) {
    throw new ImportError("Usage: node scripts/stats-import.mjs <private-file> --dry-run|--apply");
  }
  const path = realpathSync(file);
  const rel = relative(realpathSync(new URL("../", import.meta.url)), path);
  if (!isAbsolute(rel) && !rel.startsWith(".." + sep)) {
    throw new ImportError("Keep the private export outside the repository.");
  }
  const days = validateDays(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  if (mode === "--dry-run") return "Daily totals validated locally. Dry run cannot check slugs. No changes made.";

  const db = await connect();
  const { data, error } = await db.rpc("stats_write", { p_event: { kind: "import", days } });
  const skipped = typeof data === "string" && /^imported:(\d+)$/.exec(data);
  if (error || (data !== "imported" && !skipped)) {
    throw new ImportError("Import unconfirmed. Check for a prior import or overlapping native days.");
  }
  return skipped ? "Daily totals imported. Unknown slugs skipped: " + skipped[1] : "Daily totals imported.";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await run(process.argv.slice(2)));
  } catch (error) {
    // Never echo private file paths, JSON excerpts or backend errors.
    console.error(error instanceof ImportError ? error.message : "Import failed. Check the file and connection.");
    process.exitCode = 1;
  }
}
