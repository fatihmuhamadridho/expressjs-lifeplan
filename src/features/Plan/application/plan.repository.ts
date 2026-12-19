export type PlanInput = {
  name: string;
  goal: string;
  timeline: string;
  progress: number;
  weeks: number;
  tasks: number;
  focus: string;
  status: 'In Progress' | 'Completed' | 'On Hold' | 'Not Started';
  manualStatus?: 'In Progress' | 'Completed' | 'On Hold' | 'Not Started' | null;
};
export type Plan = PlanInput & { id: string; createdAt: Date; updatedAt: Date; milestoneCount?: number };
export type WeekInput = { planId: string; week: string; start: string; end: string };
export type Week = WeekInput & {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  taskCount?: number;
  completedTaskCount?: number;
};
export type PlanMilestoneInput = {
  planId?: string;
  title: string;
  period: 'Monthly' | 'Quarterly' | 'Yearly' | 'Custom';
  due: string;
  target: number;
  current: number;
  successThreshold?: number;
  note: string;
  manualStatus: 'To Do' | 'In Progress' | 'Completed' | 'Failed' | null;
};
export type PlanMilestone = PlanMilestoneInput & {
  id: string;
  planId: string;
  createdAt: Date;
  updatedAt: Date;
  status?: NonNullable<PlanMilestoneInput['manualStatus']>;
};
export type ResourceList<T> = {
  data: T[];
  meta: { page: number; limit: number; totalItems: number; totalPages: number };
};

export abstract class PlanRepository {
  abstract listPlans(userId: string, page: number, limit: number): Promise<ResourceList<Plan>>;
  abstract reorderPlan(userId: string, id: string, targetId: string, position: 'before' | 'after'): Promise<void>;
  abstract listPlanMilestones(userId: string, planId: string): Promise<PlanMilestone[]>;
  abstract listAllPlanMilestones(userId: string): Promise<PlanMilestone[]>;
  abstract reorderMilestone(userId: string, id: string, targetId: string, position: 'before' | 'after'): Promise<void>;
  abstract reorderMilestonePeriod(
    userId: string,
    id: string,
    targetId: string,
    position: 'before' | 'after'
  ): Promise<void>;
  abstract createPlanMilestone(userId: string, planId: string, input: PlanMilestoneInput): Promise<PlanMilestone>;
  abstract updatePlanMilestone(
    userId: string,
    planId: string,
    id: string,
    input: Partial<PlanMilestoneInput>
  ): Promise<PlanMilestone | null>;
  abstract deletePlanMilestone(userId: string, planId: string, id: string): Promise<boolean>;
  abstract findPlan(userId: string, id: string): Promise<Plan | null>;
  abstract createPlan(userId: string, input: PlanInput): Promise<Plan>;
  abstract updatePlan(userId: string, id: string, input: Partial<PlanInput>): Promise<Plan | null>;
  abstract deletePlan(userId: string, id: string): Promise<'deleted' | 'not_found'>;
  abstract listWeeks(
    userId: string,
    page: number,
    limit: number,
    planId?: string,
    order?: 'newest'
  ): Promise<ResourceList<Week>>;
  abstract findWeek(userId: string, id: string): Promise<Week | null>;
  abstract createWeek(userId: string, input: WeekInput): Promise<Week>;
  abstract duplicateWeek(userId: string, id: string, input: WeekInput): Promise<Week | null>;
  abstract updateWeek(userId: string, id: string, input: Partial<WeekInput>): Promise<Week | null>;
  abstract deleteWeek(userId: string, id: string): Promise<boolean>;
}
