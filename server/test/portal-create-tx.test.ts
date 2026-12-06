import { describe, expect, it } from 'vitest';
import { openMemoryDb, type Db } from '../src/db.js';
import { CustomerStore } from '../src/customers.js';
import { PortalStore } from '../src/portal.js';

/**
 * Live Postgres uses a pool: `Db.tx` holds a dedicated connection, but
 * `PortalStore.create` used to look the new row up on `this.db` (a different
 * pool client). Under READ COMMITTED that client cannot see the uncommitted
 * INSERT, so create returned null and approve crashed on `l.id`
 * (`Cannot read properties of null (reading 'id')`). PGlite tests share one
 * connection, so they never caught this. This wrapper pretends the outer
 * "pool" cannot see uncommitted `customer_users` rows.
 */
function simulatePool(real: Db) {
  const hidden = new Set<string>();
  const pool: Db = {
    all: real.all.bind(real),
    get: async (sql: string, ...p: unknown[]) => {
      if (/FROM customer_users WHERE id\s*=/.test(sql) && hidden.has(String(p[0]))) return undefined;
      return real.get(sql, ...p);
    },
    run: real.run.bind(real),
    tx: real.tx.bind(real),
  } as Db;
  const tx: Db = {
    all: real.all.bind(real),
    get: real.get.bind(real),
    run: async (sql: string, ...p: unknown[]) => {
      const n = await real.run(sql, ...p);
      if (/INSERT INTO customer_users/i.test(sql)) hidden.add(String(p[0]));
      return n;
    },
    tx: real.tx.bind(real),
  } as Db;
  return { pool, tx };
}

describe('PortalStore.create inside a pooled transaction', () => {
  it('returns the new login by reading it on the same connection it inserted on', async () => {
    const real = await openMemoryDb();
    const { pool, tx } = simulatePool(real);
    const customer = await new CustomerStore(real).add({ name: 'TEST Approve Co', phone: '9000000999', email: 'test-approve@example.test' }, null);
    const portal = new PortalStore(pool, 'test-secret-for-portal-create-tx-regression');
    const login = await portal.create(customer.id, { name: 'TEST Approve Co', phone: '9000000999', email: 'test-approve@example.test' }, 'TempPass9x', null, tx);
    expect(login.id).toBeTruthy();
    expect(login.customerId).toBe(customer.id);
    expect(login.email).toBe('test-approve@example.test');
  });
});
