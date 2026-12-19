import type { Db, Document } from 'mongodb';
import type { Plan, PlanMilestone } from '../application/plan.repository';
import type { Task } from '../../Task/application/task.repository';
import { loadWeekSchedules } from './week-schedules';

export async function loadPlanProgress(database: Db, userId: string): Promise<Plan[]> {
  const [plans, tasks, milestones, schedules] = await Promise.all([
    database
      .collection<Document & Omit<Plan, 'id'> & { _id: string; userId: string }>('plans')
      .find({ userId })
      .toArray(),
    database.collection<Document & Task & { userId: string }>('tasks').find({ userId }).toArray(),
    database.collection<Document & PlanMilestone & { userId: string }>('plan_milestones').find({ userId }).toArray(),
    loadWeekSchedules(database, userId),
  ]);
  return plans.map(({ _id, userId: _owner, ...plan }) => {
    const linkedTasks = tasks.filter((task) => task.plan === plan.name);
    const linkedMilestones = milestones.filter((milestone) => milestone.planId === _id);
    const amount = linkedMilestones.reduce(
      (sum, milestone) =>
        sum +
        (milestone.manualStatus === 'Completed'
          ? 100
          : milestone.target > 0
            ? Math.min(100, Math.max(0, (milestone.current / milestone.target) * 100))
            : 0),
      0
    );
    const average = linkedMilestones.length ? amount / linkedMilestones.length : 0;
    const progress = Math.round(average);
    const status =
      plan.manualStatus !== undefined && plan.manualStatus !== null
        ? plan.manualStatus
        : plan.manualStatus === undefined && plan.status === 'On Hold'
          ? 'On Hold'
          : average >= 100
            ? 'Completed'
            : average > 0
              ? 'In Progress'
              : 'Not Started';
    return {
      ...plan,
      id: _id,
      progress,
      status,
      milestoneCount: linkedMilestones.length,
      tasks: linkedTasks.length,
      weeks: new Set(schedules.get(plan.name)?.values() ?? []).size,
    };
  });
}
