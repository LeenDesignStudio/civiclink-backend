/**
 * Names of test and fixture jurisdictions created by hand ("Test", "Fixture 2", "Dummy County").
 * Migration 20261224130000 retired the ones in the database; the lookup also skips any that remain
 * or are added later, so a card never says "Your ZIP code overlaps Test and United States".
 * Keep in step with the migration's pattern.
 */
const FIXTURE_NAME = /^\s*(test|testing|fixture|dummy|placeholder)(\s|[0-9_-]|$)/i;

export function isFixtureName(name: string): boolean {
  return FIXTURE_NAME.test(name);
}
