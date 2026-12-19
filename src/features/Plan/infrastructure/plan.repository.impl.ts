import type { Collection, Db, Document } from 'mongodb';
import { ApiError } from '../../../common/utils/api';
import { loadPlanProgress } from './plan-progress';
import { milestoneStatus } from '../application/milestone-status';
import { calculateTaskStatus, effectiveTaskDueDate } from '../../Task/application/task-status';
import type { TaskInput } from '../../Task/application/task.repository';
import {
  PlanRepository,
  type Plan,
  type PlanInput,
  type PlanMilestone,
  type PlanMilestoneInput,
  type ResourceList,
  type Week,
  type WeekInput,
} from '../application/plan.repository';

type PlanDocument = Document & Omit<Plan, 'id'> & { _id: string; userId: string };
type WeekDocument = Document & Omit<Week, 'id'> & { _id: string; userId: string };
type GoalReference = Document & { _id: string; userId: string; title: string; archived?: boolean };
type MilestoneReference = Document & { _id: string; userId: string; goalId: string; title: string };
type TaskReference = Document & TaskInput & { _id: string; userId: string };
type PlanMilestoneDocument = Document & Omit<PlanMilestone, 'id'> & { _id: string; userId: string };

function validateMilestonePeriod(period: PlanMilestoneInput['period'], due: string): void {
  const month = Number(due.slice(5, 7));
  const day = due.slice(8, 10);
  if (
    (period === 'Monthly' && day !== '01') ||
    (period === 'Quarterly' && (day !== '01' || ![1, 4, 7, 10].includes(month))) ||
    (period === 'Yearly' && due.slice(5) !== '01-01')
  )
    throw new ApiError(400, 'invalid_period', 'The date must correspond to the selected period.');
}
type PlanOrder = Document & { _id: string; ids: string[]; version: number };

function mapPlan(item: PlanDocument): Plan {
  const { _id, userId: _owner, ...data } = item;
  return { ...data, id: _id };
}

function mapWeek(item: WeekDocument): Week {
  const { _id, userId: _owner, ...data } = item;
  return { ...data, id: _id };
}

function pageResult<T, D extends Document>(
  items: D[],
  totalItems: number,
  page: number,
  limit: number,
  map: (item: D) => T
): ResourceList<T> {
  return {
    data: items.map(map),
    meta: { page, limit, totalItems, totalPages: Math.max(1, Math.ceil(totalItems / limit)) },
  };
}

export class PlanRepositoryImpl extends PlanRepository {
  private readonly plans: Collection<PlanDocument>;
  private readonly weeks: Collection<WeekDocument>;
  private readonly tasks: Collection<TaskReference>;
  private readonly goals: Collection<GoalReference>;
  private readonly milestones: Collection<MilestoneReference>;

  constructor(private readonly database: Db) {
    super();
    this.plans = database.collection<PlanDocument>('plans');
    this.weeks = database.collection<WeekDocument>('weeks');
    this.tasks = database.collection<TaskReference>('tasks');
    this.goals = database.collection<GoalReference>('goals');
    this.milestones = database.collection<MilestoneReference>('milestones');
  }

  private async mapPlans(items: PlanDocument[]): Promise<Plan[]> {
    if (!items.length) return [];
    const progress = new Map((await loadPlanProgress(this.database, items[0].userId)).map((plan) => [plan.id, plan]));
    return items.map((item) => progress.get(item._id) ?? mapPlan(item));
  }

  async listPlanMilestones(userId: string, planId: string): Promise<PlanMilestone[]> {
    if (!(await this.plans.findOne({ userId, _id: planId })))
      throw new ApiError(404, 'plan_not_found', 'Plan was not found.');
    const items = (await this.orderedMilestones(userId)).filter((item) => item.planId === planId);
    return items.map(({ _id, userId: _owner, ...item }) => ({ ...item, id: _id, status: milestoneStatus(item) }));
  }

  async listAllPlanMilestones(userId: string): Promise<PlanMilestone[]> {
    const items = await this.orderedMilestones(userId);
    return items.map(({ _id, userId: _owner, ...item }) => ({ ...item, id: _id, status: milestoneStatus(item) }));
  }

  private async orderedMilestones(userId: string): Promise<PlanMilestoneDocument[]> {
    const [items, order, periodOrder] = await Promise.all([
      this.database
        .collection<PlanMilestoneDocument>('plan_milestones')
        .find({ userId })
        .sort({ due: -1, createdAt: 1, _id: 1 })
        .toArray(),
      this.database.collection<PlanOrder>('plan_milestone_orders').findOne({ _id: userId }),
      this.database.collection<PlanOrder>('plan_milestone_period_orders').findOne({ _id: userId }),
    ]);
    const ranks = new Map((order?.ids ?? []).map((id, index) => [id, index]));
    const groups = new Map<string, PlanMilestoneDocument[]>();
    for (const item of items) {
      const key = `${item.period}|${item.due}`;
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }
    for (const group of groups.values())
      group.sort(
        (a, b) => (ranks.get(a._id) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b._id) ?? Number.MAX_SAFE_INTEGER)
      );
    const periodRanks = new Map((periodOrder?.ids ?? []).map((id, index) => [id, index]));
    return [...groups.entries()]
      .sort(
        ([a], [b]) => (periodRanks.get(a) ?? Number.MAX_SAFE_INTEGER) - (periodRanks.get(b) ?? Number.MAX_SAFE_INTEGER)
      )
      .flatMap(([, group]) => group);
  }

  async reorderMilestonePeriod(
    userId: string,
    id: string,
    targetId: string,
    position: 'before' | 'after'
  ): Promise<void> {
    const orders = this.database.collection<PlanOrder>('plan_milestone_period_orders');
    for (let attempt = 0; attempt < 3; attempt++) {
      const order = await orders.findOne({ _id: userId });
      const items = await this.orderedMilestones(userId);
      const source = items.find((item) => item._id === id);
      const target = items.find((item) => item._id === targetId);
      if (!source || !target) throw new ApiError(404, 'milestone_not_found', 'One or both milestones were not found.');
      const sourceKey = `${source.period}|${source.due}`;
      const targetKey = `${target.period}|${target.due}`;
      if (sourceKey === targetKey) throw new ApiError(400, 'invalid_order', 'Select two different periods.');
      const ids = [...new Set(items.map((item) => `${item.period}|${item.due}`))].filter((key) => key !== sourceKey);
      ids.splice(ids.indexOf(targetKey) + (position === 'after' ? 1 : 0), 0, sourceKey);
      if (order) {
        const result = await orders.updateOne(
          { _id: userId, version: order.version },
          { $set: { ids }, $inc: { version: 1 } }
        );
        if (result.modifiedCount) return;
      } else {
        try {
          await orders.insertOne({ _id: userId, ids, version: 1 });
          return;
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) throw error;
        }
      }
    }
    throw new ApiError(409, 'order_conflict', 'Period order changed. Please try again.');
  }

  async reorderMilestone(userId: string, id: string, targetId: string, position: 'before' | 'after'): Promise<void> {
    const orders = this.database.collection<PlanOrder>('plan_milestone_orders');
    for (let attempt = 0; attempt < 3; attempt++) {
      const order = await orders.findOne({ _id: userId });
      const items = await this.orderedMilestones(userId);
      const source = items.find((item) => item._id === id);
      const target = items.find((item) => item._id === targetId);
      if (!source || !target) throw new ApiError(404, 'milestone_not_found', 'One or both milestones were not found.');
      if (source.period !== target.period || source.due !== target.due)
        throw new ApiError(400, 'invalid_order', 'Milestones must belong to the same period.');
      const ids = items.map((item) => item._id).filter((itemId) => itemId !== id);
      ids.splice(ids.indexOf(targetId) + (position === 'after' ? 1 : 0), 0, id);
      if (order) {
        const result = await orders.updateOne(
          { _id: userId, version: order.version },
          { $set: { ids }, $inc: { version: 1 } }
        );
        if (result.modifiedCount) return;
      } else {
        try {
          await orders.insertOne({ _id: userId, ids, version: 1 });
          return;
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) throw error;
        }
      }
    }
    throw new ApiError(409, 'order_conflict', 'Milestone order changed. Please try again.');
  }

  async createPlanMilestone(userId: string, planId: string, input: PlanMilestoneInput): Promise<PlanMilestone> {
    if (!(await this.plans.findOne({ userId, _id: planId })))
      throw new ApiError(404, 'plan_not_found', 'Plan was not found.');
    validateMilestonePeriod(input.period, input.due);
    const now = new Date();
    const item: PlanMilestoneDocument = {
      _id: crypto.randomUUID(),
      userId,
      planId,
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    await this.database.collection<PlanMilestoneDocument>('plan_milestones').insertOne(item);
    const { _id, userId: _owner, ...data } = item;
    return { ...data, id: _id, status: milestoneStatus(data) };
  }

  async updatePlanMilestone(
    userId: string,
    planId: string,
    id: string,
    input: Partial<PlanMilestoneInput>
  ): Promise<PlanMilestone | null> {
    const collection = this.database.collection<PlanMilestoneDocument>('plan_milestones');
    const existing = await collection.findOne({ _id: id, userId, planId });
    if (!existing) return null;
    if (input.planId && !(await this.plans.findOne({ userId, _id: input.planId })))
      throw new ApiError(404, 'plan_not_found', 'Plan was not found.');
    validateMilestonePeriod(input.period ?? existing.period, input.due ?? existing.due);
    const item = await collection.findOneAndUpdate(
      { _id: id, userId, planId },
      { $set: { ...input, updatedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!item) return null;
    const { _id, userId: _owner, ...data } = item;
    return { ...data, id: _id, status: milestoneStatus(data) };
  }

  async deletePlanMilestone(userId: string, planId: string, id: string): Promise<boolean> {
    return (
      (await this.database.collection<PlanMilestoneDocument>('plan_milestones').deleteOne({ _id: id, userId, planId }))
        .deletedCount === 1
    );
  }

  async listPlans(userId: string, page: number, limit: number): Promise<ResourceList<Plan>> {
    const items = await this.orderedPlans(userId);
    const total = items.length;
    return {
      data: await this.mapPlans(items.slice((page - 1) * limit, page * limit)),
      meta: { page, limit, totalItems: total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  private async orderedPlans(userId: string): Promise<PlanDocument[]> {
    const [items, order] = await Promise.all([
      this.plans.find({ userId }).sort({ createdAt: -1, _id: -1 }).toArray(),
      this.database.collection<PlanOrder>('plan_orders').findOne({ _id: userId }),
    ]);
    if (!order) return items;
    const ranks = new Map(order.ids.map((id, index) => [id, index]));
    return items.sort((a, b) => (ranks.get(a._id) ?? -1) - (ranks.get(b._id) ?? -1));
  }

  async reorderPlan(userId: string, id: string, targetId: string, position: 'before' | 'after'): Promise<void> {
    const orders = this.database.collection<PlanOrder>('plan_orders');
    for (let attempt = 0; attempt < 3; attempt++) {
      const order = await orders.findOne({ _id: userId });
      const items = await this.orderedPlans(userId);
      if (!items.some((item) => item._id === id) || !items.some((item) => item._id === targetId))
        throw new ApiError(404, 'plan_not_found', 'One or both plans were not found.');
      const ids = items.map((item) => item._id).filter((itemId) => itemId !== id);
      ids.splice(ids.indexOf(targetId) + (position === 'after' ? 1 : 0), 0, id);
      if (order) {
        const result = await orders.updateOne(
          { _id: userId, version: order.version },
          { $set: { ids }, $inc: { version: 1 } }
        );
        if (result.modifiedCount) return;
      } else {
        try {
          await orders.insertOne({ _id: userId, ids, version: 1 });
          return;
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) throw error;
        }
      }
    }
    throw new ApiError(409, 'order_conflict', 'Plan order changed. Please try again.');
  }

  async findPlan(userId: string, id: string): Promise<Plan | null> {
    const item = await this.plans.findOne({ userId, _id: id });
    return item ? (await this.mapPlans([item]))[0] : null;
  }

  async createPlan(userId: string, input: PlanInput): Promise<Plan> {
    const goal = await this.goals.findOne({ userId, title: input.goal, archived: { $ne: true } });
    if (!goal) throw new ApiError(404, 'goal_not_found', 'An active goal with that title was not found.');
    const now = new Date();
    const item: PlanDocument = { _id: crypto.randomUUID(), userId, ...input, createdAt: now, updatedAt: now };
    await this.plans.insertOne(item);
    const [startDate, endDate] = input.timeline.split('–').map((part) => part.trim());
    await this.milestones.insertOne({
      _id: crypto.randomUUID(),
      userId,
      goalId: goal._id,
      title: input.name,
      timeline: input.timeline,
      progress: input.progress,
      ...(startDate && { startDate }),
      ...(endDate && { endDate }),
      createdAt: now,
      updatedAt: now,
    });
    return (await this.mapPlans([item]))[0];
  }

  async updatePlan(userId: string, id: string, input: Partial<PlanInput>): Promise<Plan | null> {
    const existing = await this.plans.findOne({ userId, _id: id });
    if (!existing) return null;
    const next = { ...existing, ...input };
    let oldGoal: GoalReference | null = null;
    let nextGoal: GoalReference | null = null;
    if (input.goal !== undefined && input.goal !== existing.goal) {
      oldGoal = await this.goals.findOne({ userId, title: existing.goal });
      nextGoal = await this.goals.findOne({ userId, title: input.goal, archived: { $ne: true } });
      if (!nextGoal) throw new ApiError(404, 'goal_not_found', 'An active goal with that title was not found.');
    }
    oldGoal ??= await this.goals.findOne({ userId, title: existing.goal });
    const item = await this.plans.findOneAndUpdate(
      { userId, _id: id, updatedAt: existing.updatedAt },
      { $set: { ...input, updatedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (
      item &&
      (existing.name !== next.name ||
        existing.timeline !== next.timeline ||
        existing.progress !== next.progress ||
        nextGoal)
    ) {
      const [startDate, endDate] = next.timeline.split('–').map((part) => part.trim());
      if (oldGoal) {
        await this.milestones.updateMany(
          { userId, goalId: oldGoal._id, title: existing.name },
          {
            $set: {
              ...(nextGoal ? { goalId: nextGoal._id } : {}),
              title: next.name,
              timeline: next.timeline,
              progress: next.progress,
              ...(startDate ? { startDate } : {}),
              ...(endDate ? { endDate } : {}),
              updatedAt: new Date(),
            },
          }
        );
      }
    }
    if (item && existing.name !== next.name)
      await this.tasks.updateMany(
        { userId, plan: existing.name },
        { $set: { plan: next.name, updatedAt: new Date() } }
      );
    return item ? (await this.mapPlans([item]))[0] : null;
  }

  async deletePlan(userId: string, id: string): Promise<'deleted' | 'not_found'> {
    const plan = await this.plans.findOne({ userId, _id: id });
    if (!plan) return 'not_found';
    const goal = await this.goals.findOne({ userId, title: plan.goal });
    await this.tasks.updateMany({ userId, plan: plan.name }, { $set: { plan: '', week: null, updatedAt: new Date() } });
    await this.weeks.deleteMany({ userId, planId: id });
    if (goal) await this.milestones.deleteMany({ userId, goalId: goal._id, title: plan.name });
    const result = await this.plans.deleteOne({ userId, _id: id, updatedAt: plan.updatedAt });
    if (result.deletedCount)
      await this.database.collection<PlanMilestoneDocument>('plan_milestones').deleteMany({ userId, planId: id });
    return result.deletedCount > 0 ? 'deleted' : 'not_found';
  }

  async listWeeks(
    userId: string,
    page: number,
    limit: number,
    planId?: string,
    order?: 'newest'
  ): Promise<ResourceList<Week>> {
    const query = { userId, ...(planId ? { planId } : {}) };
    const [items, total] = await Promise.all([
      this.weeks
        .find(query)
        .collation({ locale: 'en', numericOrdering: true })
        .sort(order === 'newest' ? { week: -1, _id: -1 } : { start: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      this.weeks.countDocuments(query),
    ]);
    if (order !== 'newest' || !planId || !items.length) return pageResult(items, total, page, limit, mapWeek);
    const plan = await this.plans.findOne({ userId, _id: planId });
    const relevantTasks = plan
      ? await this.tasks
          .find({ userId, plan: plan.name, week: { $in: items.flatMap((week) => [week.week, week._id]) } })
          .toArray()
      : [];
    const now = Date.now();
    const data = items.map((week) => {
      const tasks = relevantTasks.filter((task) => task.week === week.week || task.week === week._id);
      return {
        ...mapWeek(week),
        taskCount: tasks.length,
        completedTaskCount: tasks.filter(
          (task) =>
            calculateTaskStatus({ ...task, effectiveDue: effectiveTaskDueDate(task.due, week.end) }, now) ===
            'Completed'
        ).length,
      };
    });
    return { data, meta: { page, limit, totalItems: total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  async findWeek(userId: string, id: string): Promise<Week | null> {
    const item = await this.weeks.findOne({ userId, _id: id });
    return item ? mapWeek(item) : null;
  }

  async createWeek(userId: string, input: WeekInput): Promise<Week> {
    if (!(await this.plans.findOne({ userId, _id: input.planId })))
      throw new ApiError(404, 'plan_not_found', 'The selected plan was not found.');
    if (await this.weeks.findOne({ userId, planId: input.planId, week: input.week }))
      throw new ApiError(409, 'week_exists', 'This week number already exists in this plan.');
    const now = new Date();
    const item: WeekDocument = { _id: crypto.randomUUID(), userId, ...input, createdAt: now, updatedAt: now };
    await this.weeks.insertOne(item);
    return mapWeek(item);
  }

  async updateWeek(userId: string, id: string, input: Partial<WeekInput>): Promise<Week | null> {
    const existing = await this.weeks.findOne({ userId, _id: id });
    if (!existing) return null;
    if (input.planId !== undefined && input.planId !== existing.planId)
      throw new ApiError(400, 'invalid_plan', 'A week cannot be moved to a different plan.');
    if (
      input.week &&
      input.week !== existing.week &&
      (await this.weeks.findOne({ userId, planId: existing.planId, week: input.week }))
    )
      throw new ApiError(409, 'week_exists', 'This week number already exists in this plan.');
    const plan = await this.plans.findOne({ userId, _id: existing.planId });
    const item = await this.weeks.findOneAndUpdate(
      { userId, _id: id, updatedAt: existing.updatedAt },
      { $set: { ...input, updatedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (item && plan && existing.week !== item.week)
      await this.tasks.updateMany(
        { userId, plan: plan.name, week: existing.week },
        { $set: { week: item.week, updatedAt: new Date() } }
      );
    return item ? mapWeek(item) : null;
  }

  async duplicateWeek(userId: string, id: string, input: WeekInput): Promise<Week | null> {
    return this.database.client.withSession((session) =>
      session.withTransaction(async () => {
        const source = await this.weeks.findOne({ userId, _id: id }, { session });
        if (!source) return null;
        if (input.planId !== source.planId)
          throw new ApiError(400, 'invalid_plan', 'A duplicate week must belong to the same plan.');
        const plan = await this.plans.findOne({ userId, _id: source.planId }, { session });
        if (!plan) throw new ApiError(404, 'plan_not_found', 'The selected plan was not found.');
        if (await this.weeks.findOne({ userId, planId: source.planId, week: input.week }, { session }))
          throw new ApiError(409, 'week_exists', 'This week number already exists in this plan.');
        const tasks = await this.tasks
          .find({ userId, plan: plan.name, week: { $in: [source.week, source._id] } }, { session })
          .sort({ createdAt: 1, _id: 1 })
          .toArray();
        const now = new Date();
        const copy: WeekDocument = { _id: crypto.randomUUID(), userId, ...input, createdAt: now, updatedAt: now };
        const offset = Date.parse(input.start) - Date.parse(source.start);
        await this.weeks.insertOne(copy, { session });
        if (tasks.length)
          await this.tasks.insertMany(
            tasks.map((task) => ({
              _id: crypto.randomUUID(),
              userId,
              title: task.title,
              plan: plan.name,
              week: copy.week,
              priority: task.priority,
              target: task.target,
              successThreshold: task.successThreshold,
              current: 0,
              manualStatus: null,
              reachedAt: null,
              due: task.due ? new Date(Date.parse(task.due) + offset).toISOString().slice(0, 10) : null,
              createdAt: now,
              updatedAt: now,
            })),
            { session }
          );
        return mapWeek(copy);
      })
    );
  }

  async deleteWeek(userId: string, id: string): Promise<boolean> {
    const week = await this.weeks.findOne({ userId, _id: id });
    if (!week) return false;
    const plan = await this.plans.findOne({ userId, _id: week.planId });
    if (plan)
      await this.tasks.updateMany(
        { userId, plan: plan.name, week: { $in: [week._id, week.week] } },
        { $set: { week: null, updatedAt: new Date() } }
      );
    const result = await this.weeks.deleteOne({ userId, _id: id, updatedAt: week.updatedAt });
    return result.deletedCount > 0;
  }
}
