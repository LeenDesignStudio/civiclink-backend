export interface MunicipalityRow {
  id: string;
  name: string;
  hasBoundary: boolean;
}

export interface MunicipalityOption {
  placeId: string;
  name: string;
  boundaryAvailable: boolean;
}

/**
 * The name a resident looks for. Census names carry the legal type in lower case ("Somerset town",
 * "Frederick city") and the loader tells a city from a county of the same name with its geoid
 * ("Baltimore (2404000)"). Both are dropped; a capitalised word that is part of the name ("Ocean
 * City", "Garrett Park") stays.
 */
export function plainMunicipalityName(name: string): string {
  const trimmed = name.trim();
  const cleaned = trimmed
    .replace(/\s+\(\d+\)$/, '')
    .replace(/\s+(?:city|town|village|borough|township|municipality|plantation)$/, '')
    .trim();
  return cleaned.length > 0 ? cleaned : trimmed;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/**
 * Picker options for one state, sorted by name. When dropping the type would make two places read
 * the same ("Example city" and "Example township"), those keep their stored names.
 */
export function municipalityOptions(rows: MunicipalityRow[]): MunicipalityOption[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = plainMunicipalityName(row.name).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return rows
    .map((row) => {
      const plain = plainMunicipalityName(row.name);
      const clash = (counts.get(plain.toLowerCase()) ?? 0) > 1;
      return {
        placeId: row.id,
        name: clash ? row.name.trim() : plain,
        boundaryAvailable: row.hasBoundary,
      };
    })
    .sort(
      (left, right) =>
        collator.compare(left.name, right.name) || left.placeId.localeCompare(right.placeId),
    );
}
