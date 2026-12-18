import assert from 'node:assert/strict';
import test from 'node:test';
import type { Db } from 'mongodb';
import { loadPlanProgress } from '../src/features/Plan/infrastructure/plan-progress';
import { calculateGoalProgress } from '../src/features/Goal/application/goal-progress';

test('plan progress follows its own milestones and propagates to the goal', async () => {
  const collections: Record<string, Record<string, unknown>[]> = {
    plans: [
      { _id: 'a', userId: 'one', name: 'A', goal: 'Goal', status: 'In Progress', progress: 70 },
      { _id: 'b', userId: 'one', name: 'B', goal: 'Goal', status: 'Completed', progress: 100 },
      { _id: 'c', userId: 'one', name: 'C', goal: 'Other', status: 'On Hold', progress: 0 },
    ],
    tasks: [{ userId: 'one', plan: 'B', current: 10, target: 10 }],
    weeks: [{ _id: 'week-id', userId: 'one', planId: 'a', week: 'Week 1', start: '2026-01-01', end: '2026-01-07' }],
    plan_milestones: [
      { userId: 'one', planId: 'a', current: 5, target: 10, manualStatus: null },
      { userId: 'one', planId: 'a', current: 0, target: 10, manualStatus: 'Completed' },
      { userId: 'one', planId: 'c', current: 20, target: 10, manualStatus: null },
      { userId: 'other', planId: 'a', current: 0, target: 10, manualStatus: null },
    ],
  };
  const database = {
    collection: (name: string) => ({
      find: (query: { userId: string }) => ({
        toArray: async () => collections[name].filter((item) => item.userId === query.userId),
      }),
    }),
  } as unknown as Db;
  const plans = await loadPlanProgress(database, 'one');
  assert.equal(plans[0].progress, 75);
  assert.equal(plans[0].status, 'In Progress');
  assert.equal(plans[0].weeks, 1);
  assert.equal(plans[1].progress, 0);
  assert.equal(plans[1].status, 'Not Started');
  assert.equal(plans[1].tasks, 1);
  assert.equal(plans[2].progress, 100);
  assert.equal(plans[2].status, 'On Hold');
  assert.equal(calculateGoalProgress({ title: 'Goal', progress: 0 }, plans), 38);
  collections.plans[0].manualStatus = 'Completed';
  collections.plans[2].manualStatus = null;
  const updated = await loadPlanProgress(database, 'one');
  assert.equal(updated[0].status, 'Completed');
  assert.equal(updated[0].progress, 75);
  assert.equal(updated[2].status, 'Completed');
});
