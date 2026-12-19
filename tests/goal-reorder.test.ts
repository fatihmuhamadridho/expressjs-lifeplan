import assert from 'node:assert/strict';
import test from 'node:test';
import type { Db } from 'mongodb';
import { GoalRepositoryImpl } from '../src/features/Goal/infrastructure/goal.repository.impl';

test('goal ordering persists across pages and stays scoped to the user', async () => {
  const goals = [
    { _id: 'a', userId: 'one', archived: false, createdAt: new Date('2026-03-01') },
    { _id: 'b', userId: 'one', archived: false, createdAt: new Date('2026-02-01') },
    { _id: 'c', userId: 'one', archived: false, createdAt: new Date('2026-01-01') },
    { _id: 'archived', userId: 'one', archived: true, createdAt: new Date('2025-01-01') },
    { _id: 'other', userId: 'other', archived: false, createdAt: new Date('2026-01-01') },
  ];
  const orders = new Map<string, { _id: string; ids: string[]; version: number }>();
  const database = {
    collection: (name: string) => {
      if (name === 'goal_orders')
        return {
          findOne: async ({ _id }: { _id: string }) => orders.get(_id) ?? null,
          insertOne: async (order: { _id: string; ids: string[]; version: number }) => {
            orders.set(order._id, order);
          },
          updateOne: async (filter: { _id: string; version: number }, update: { $set: { ids: string[] } }) => {
            const current = orders.get(filter._id);
            if (!current || current.version !== filter.version) return { modifiedCount: 0 };
            orders.set(filter._id, { ...current, ids: update.$set.ids, version: current.version + 1 });
            return { modifiedCount: 1 };
          },
        };
      return {
        find: ({ userId }: { userId: string }) => {
          const items = name === 'goals' ? goals.filter((goal) => goal.userId === userId) : [];
          return { sort: () => ({ toArray: async () => [...items] }), toArray: async () => [...items] };
        },
      };
    },
  } as unknown as Db;
  const repository = new GoalRepositoryImpl(database);
  await repository.reorder('one', 'c', 'a', 'before');
  assert.deepEqual(
    (await repository.list('one', 1, 2, false)).data.map((goal) => goal.id),
    ['c', 'a']
  );
  assert.deepEqual(
    (await repository.list('one', 2, 2, false)).data.map((goal) => goal.id),
    ['b']
  );
  await repository.reorder('one', 'a', 'b', 'after');
  assert.deepEqual(
    (await repository.list('one', 1, 10, false)).data.map((goal) => goal.id),
    ['c', 'b', 'a']
  );
  await assert.rejects(repository.reorder('one', 'other', 'a', 'before'));
  await assert.rejects(repository.reorder('one', 'archived', 'a', 'before'));
});
