import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../helpers/test-db';

/** Migration 0010_orders_customer_email_index (D-66). Up/down round-trip runs in the CI migrations job. */
let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.destroy());

describe('migration 0010_orders_customer_email_index', () => {
  it('adds a partial index on orders.customer_email', async () => {
    const { rows } = await t.db.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE tablename = 'orders' AND indexname = 'idx_orders_customer_email'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toMatch(/\(customer_email\) WHERE \(customer_email IS NOT NULL\)/);
  });
});
