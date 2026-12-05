export const ROLES = ['INDIA_STAFF', 'CHINA_STAFF', 'INDIA_ADMIN', 'CHINA_ADMIN', 'SUPER_ADMIN', 'MARKETPLACE_TEAM', 'SUPPLIER'] as const;
export type Role = (typeof ROLES)[number];
export const isRole = (r: unknown): r is Role => ROLES.includes(r as Role);

export interface Sides { india: boolean; china: boolean; admin: boolean; superAdmin: boolean }
export function sides(role: Role): Sides {
  const superAdmin = role === 'SUPER_ADMIN';
  return {
    india: superAdmin || role.startsWith('INDIA'),
    china: superAdmin || role.startsWith('CHINA'),
    admin: role.endsWith('ADMIN'),
    superAdmin,
  };
}

/**
 * Read-only visibility. The Marketplace Team sees customer AND supplier details everywhere (like the super admin), but
 * `sides()` stays catalog-only for them so every write / office action still refuses them. Use this ONLY for reads.
 */
export const fullView = (role: Role) => role === 'SUPER_ADMIN' || role === 'MARKETPLACE_TEAM';
export function viewSides(role: Role): Sides {
  return role === 'MARKETPLACE_TEAM' ? { india: true, china: true, admin: false, superAdmin: true } : sides(role);
}

/** Roles a given role may create / edit / reset. Office admins manage their own side only. */
export function manageableRoles(role: Role): Role[] {
  switch (role) {
    case 'SUPER_ADMIN': return ROLES.filter((r) => r !== 'SUPPLIER');
    case 'INDIA_ADMIN': return ['INDIA_STAFF', 'INDIA_ADMIN'];
    case 'CHINA_ADMIN': return ['CHINA_STAFF', 'CHINA_ADMIN'];
    default: return [];
  }
}

/** Capabilities returned to clients so web/mobile can render role-aware navigation. Enforcement is server-side. */
export function capabilities(role: Role) {
  const s = viewSides(role);
  return {
    customers: s.india, suppliers: s.china, rawCost: s.china, clientPricing: s.india,
    backups: role === 'SUPER_ADMIN', manageUsers: s.admin,
    /** Marketplace Team: read-only view of leads, quotes, orders, shipments, customers and suppliers. */
    readOnlyOps: role === 'MARKETPLACE_TEAM',
    currencies: ['USD', 'CNY', 'INR'], // every amount keeps its own currency; no conversion
  };
}
