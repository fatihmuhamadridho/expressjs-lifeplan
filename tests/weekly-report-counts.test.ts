import assert from 'node:assert/strict';
import test from 'node:test';
import type { Db } from 'mongodb';
import { ReportRepositoryImpl } from '../src/features/Report/infrastructure/report.repository.impl';

test('weekly total includes completed, failed, and active tasks for the user', async () => {
  const base = { userId: 'one', plan: 'Plan', due: '2099-01-01', target: 1, successThreshold: 100, reachedAt: null };
  const collections: Record<string, Record<string, unknown>[]> = {
    tasks: [
      { ...base, current: 1, manualStatus: 'Completed' },
      { ...base, current: 0, manualStatus: 'Failed' },
      { ...base, current: 0, manualStatus: 'To Do' },
      { ...base, userId: 'other', current: 1, manualStatus: 'Completed' },
    ],
    plans: [],
    weeks: [],
  };
  const database = {
    collection: (name: string) => ({
      find: (query: { userId: string }) => ({
        toArray: async () => collections[name].filter((item) => item.userId === query.userId),
      }),
    }),
  } as unknown as Db;
  const report = await new ReportRepositoryImpl(database).getWeekly('one', 2099);
  const week = report.find((entry) => entry.start <= '2099-01-01' && entry.end >= '2099-01-01');
  assert.ok(week);
  assert.equal(week.totalCount, 3);
  assert.equal(week.successCount, 1);
  assert.equal(week.failedCount, 1);
  assert.ok(Math.abs(week.successRate! - 100 / 3) < 1e-10);
});
