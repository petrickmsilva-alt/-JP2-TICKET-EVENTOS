/**
 * The generated RBAC catalog (93 actions) as consumed by the admin Segurança page.
 * Read from the same source of truth the API enforces — packages/permissions —
 * so the display can never drift from what the server actually enforces.
 * The entry list is a compile-time import, never read from node:fs at runtime.
 */
import { generatedPermissions } from '../../../packages/permissions/src/generated';

export interface PermissionCatalogEntry {
  code: string;
  description: string;
}

export const permissionCatalog: readonly PermissionCatalogEntry[] = generatedPermissions;

export function catalogByDomain(catalog: readonly PermissionCatalogEntry[]): Array<{ domain: string; entries: PermissionCatalogEntry[] }> {
  const byDomain = new Map<string, PermissionCatalogEntry[]>();
  for (const entry of catalog) {
    const domain = entry.code.split('.')[0] ?? 'other';
    if (!byDomain.has(domain)) byDomain.set(domain, []);
    byDomain.get(domain)!.push(entry);
  }
  return [...byDomain.entries()]
    .map(([domain, entries]) => ({ domain, entries }))
    .sort((a, b) => a.domain.localeCompare(b.domain));
}
