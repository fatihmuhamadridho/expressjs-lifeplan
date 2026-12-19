import type { PlanMilestoneInput } from './plan.repository';

export function milestoneStatus(
  item: PlanMilestoneInput,
  now = Date.now()
): NonNullable<PlanMilestoneInput['manualStatus']> {
  if (item.manualStatus === 'Completed') return 'Completed';
  const reached = item.target > 0 && (item.current / item.target) * 100 >= (item.successThreshold ?? 40);
  const start = new Date(`${item.due}T00:00:00.000Z`);
  const deadline = new Date(start);
  if (item.period === 'Monthly') deadline.setUTCMonth(deadline.getUTCMonth() + 1);
  else if (item.period === 'Quarterly') deadline.setUTCMonth(deadline.getUTCMonth() + 3);
  else if (item.period === 'Yearly') deadline.setUTCFullYear(deadline.getUTCFullYear() + 1);
  else deadline.setUTCDate(deadline.getUTCDate() + 1);
  if (now >= deadline.getTime() && !reached) return 'Failed';
  return item.manualStatus ?? (reached ? 'Completed' : item.current > 0 ? 'In Progress' : 'To Do');
}
