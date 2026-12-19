import assert from 'node:assert/strict';
import test from 'node:test';
import type { Db } from 'mongodb';
import { PlanRepositoryImpl } from '../src/features/Plan/infrastructure/plan.repository.impl';

test('milestones reorder within a period across plan and all-milestone views', async () => {
  const base = { userId: 'one', period: 'Monthly', due: '2026-12-01', target: 1, current: 0, manualStatus: null };
  const milestones = [
    { ...base, _id: 'a', planId: 'p1' },
    { ...base, _id: 'b', planId: 'p2' },
    { ...base, _id: 'c', planId: 'p1' },
    { ...base, _id: 'other-period', due: '2026-11-01', planId: 'p1' },
    { ...base, _id: 'other-user', userId: 'other', planId: 'p1' },
  ];
  const orders = new Map<string, { _id: string; ids: string[]; version: number }>();
  const periodOrders = new Map<string, { _id: string; ids: string[]; version: number }>();
  const database = {
    collection: (name: string) => {
      if (name === 'plan_milestone_orders' || name === 'plan_milestone_period_orders') {
        const selectedOrders = name === 'plan_milestone_orders' ? orders : periodOrders;
        return {
          findOne: async ({ _id }: { _id: string }) => selectedOrders.get(_id) ?? null,
          insertOne: async (order: { _id: string; ids: string[]; version: number }) => {
            selectedOrders.set(order._id, order);
          },
          updateOne: async (filter: { _id: string; version: number }, update: { $set: { ids: string[] } }) => {
            const order = selectedOrders.get(filter._id);
            if (!order || order.version !== filter.version) return { modifiedCount: 0 };
            selectedOrders.set(filter._id, { ...order, ids: update.$set.ids, version: order.version + 1 });
            return { modifiedCount: 1 };
          },
        };
      }
      return {
        findOne: async ({ userId, _id }: { userId: string; _id: string }) =>
          name === 'plans' && userId === 'one' && _id === 'p1' ? { _id } : null,
        find: ({ userId }: { userId: string }) => ({
          sort: () => ({ toArray: async () => milestones.filter((item) => item.userId === userId) }),
        }),
      };
    },
  } as unknown as Db;
  const repository = new PlanRepositoryImpl(database);
  await repository.reorderMilestone('one', 'c', 'a', 'before');
  assert.deepEqual(
    (await repository.listAllPlanMilestones('one')).map((item) => item.id),
    ['c', 'a', 'b', 'other-period']
  );
  assert.deepEqual(
    (await repository.listPlanMilestones('one', 'p1')).map((item) => item.id),
    ['c', 'a', 'other-period']
  );
  await repository.reorderMilestone('one', 'a', 'b', 'after');
  assert.deepEqual(
    (await repository.listAllPlanMilestones('one')).map((item) => item.id),
    ['c', 'b', 'a', 'other-period']
  );
  await assert.rejects(repository.reorderMilestone('one', 'a', 'other-period', 'before'));
  await assert.rejects(repository.reorderMilestone('one', 'a', 'other-user', 'before'));
  await repository.reorderMilestonePeriod('one', 'other-period', 'a', 'before');
  assert.deepEqual(
    (await repository.listAllPlanMilestones('one')).map((item) => item.id),
    ['other-period', 'c', 'b', 'a']
  );
  assert.deepEqual(
    (await repository.listPlanMilestones('one', 'p1')).map((item) => item.id),
    ['other-period', 'c', 'a']
  );
  await assert.rejects(repository.reorderMilestonePeriod('one', 'a', 'b', 'before'));
  await assert.rejects(repository.reorderMilestonePeriod('one', 'a', 'other-user', 'before'));
});
