import type { SeedCatalog } from "@rylow/protocol";
import { normalizeModelInfo, SeedCatalogSchema } from "@rylow/protocol";
import seedData from "./seed.json" with { type: "json" };

/**
 * The seed catalog is the single source of model ids, limits, prices and effort
 * mappings (seed.json). Each "verified" entry was checked on the provider's
 * official page named in its sourceUrl on its verifiedAt date.
 */
export const SEED_CATALOG_DATE = seedData.generatedAt;

export const SEED_CATALOG: SeedCatalog = SeedCatalogSchema.parse({
  schemaVersion: 1,
  generatedAt: SEED_CATALOG_DATE,
  models: (seedData.models as Record<string, unknown>[]).map(normalizeModelInfo),
});

/**
 * Checks whether any models in the catalog are older than maxDays (default 120 days).
 */
export function checkCatalogFreshness(
  catalog: SeedCatalog,
  maxDays = 120,
  referenceDate = new Date(),
): { ok: boolean; staleModels: string[] } {
  const staleModels: string[] = [];
  const maxAgeMs = maxDays * 24 * 60 * 60 * 1000;
  const refTime = referenceDate.getTime();

  for (const m of catalog.models) {
    const verifiedTime = new Date(m.verifiedAt ?? "").getTime();
    if (Number.isNaN(verifiedTime) || refTime - verifiedTime > maxAgeMs) {
      staleModels.push(m.ref ?? "unknown");
    }
  }

  return {
    ok: staleModels.length === 0,
    staleModels,
  };
}
