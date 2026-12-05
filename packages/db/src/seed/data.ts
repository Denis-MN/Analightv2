// Seed data (P0-03). Synthetic only (D-45, D-73): no real labs, people or
// patients, and nothing that looks real. Fixed ids so the seed is repeatable.
// Staff and patients arrive with their tables (P0-08, Phase 1).

export interface SeedTenant {
  id: string;
  slug: string;
  name: string;
}

export const SEED_TENANTS: readonly SeedTenant[] = [
  { id: '00000000-0000-4000-8000-00000000000a', slug: 'synthetic-lab-a', name: 'Synthetic Lab A' },
  { id: '00000000-0000-4000-8000-00000000000b', slug: 'synthetic-lab-b', name: 'Synthetic Lab B' },
];
