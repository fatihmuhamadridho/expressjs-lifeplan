import assert from 'node:assert/strict';
import test from 'node:test';
import { milestoneStatus } from '../src/features/Plan/application/milestone-status';
import type { PlanMilestoneInput } from '../src/features/Plan/application/plan.repository';

const item: PlanMilestoneInput = {
  title: 'Test',
  period: 'Monthly',
  due: '2026-07-01',
  current: 3,
  target: 10,
  note: '',
  manualStatus: 'In Progress',
};
const at = (value: string) => new Date(value).getTime();

test('unfinished milestones fail after the end of their period', () => {
  assert.equal(milestoneStatus(item, at('2026-07-31T23:59:59Z')), 'In Progress');
  assert.equal(milestoneStatus(item, at('2026-08-01T00:00:00Z')), 'Failed');
  assert.equal(milestoneStatus({ ...item, manualStatus: 'Completed' }, at('2026-08-01T00:00:00Z')), 'Completed');
  assert.equal(milestoneStatus({ ...item, manualStatus: null, current: 10 }, at('2026-08-01T00:00:00Z')), 'Completed');
  assert.equal(milestoneStatus({ ...item, period: 'Quarterly' }, at('2026-09-30T23:59:59Z')), 'In Progress');
  assert.equal(milestoneStatus({ ...item, period: 'Quarterly' }, at('2026-10-01T00:00:00Z')), 'Failed');
  assert.equal(milestoneStatus({ ...item, period: 'Yearly', due: '2026-01-01' }, at('2027-01-01T00:00:00Z')), 'Failed');
  assert.equal(milestoneStatus({ ...item, period: 'Custom', due: '2026-07-10' }, at('2026-07-11T00:00:00Z')), 'Failed');
});
