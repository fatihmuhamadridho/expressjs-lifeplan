import type { Collection, Db, Document } from 'mongodb';
import { ApiError } from '../../../common/utils/api';
import { TaskRepository, type Task, type TaskInput, type TaskList } from '../application/task.repository';
import { calculateTaskStatus, effectiveTaskDueDate } from '../application/task-status';
import { loadWeekSchedules } from '../../Plan/infrastructure/week-schedules';

type TaskDocument = Document &
  Omit<Task, 'id' | 'status' | 'effectiveDue' | 'weekStart' | 'weekEnd'> & { _id: string; userId: string };
type TaskOrder = Document & { _id: string; ids: string[]; version: number };

function mapTask(task: TaskDocument): Task {
  const { _id, userId: _owner, ...data } = task;
  return { ...data, id: _id };
}

export class TaskRepositoryImpl extends TaskRepository {
  private readonly tasks: Collection<TaskDocument>;

  constructor(private readonly database: Db) {
    super();
    this.tasks = database.collection<TaskDocument>('tasks');
  }

  async reorder(userId: string, id: string, targetId: string, position: 'before' | 'after'): Promise<void> {
    const orders = this.database.collection<TaskOrder>('task_orders');
    for (let attempt = 0; attempt < 3; attempt++) {
      const order = await orders.findOne({ _id: userId });
      const items = await this.tasks.find({ userId }).sort({ createdAt: -1, _id: -1 }).toArray();
      const ranks = new Map((order?.ids ?? []).map((itemId, index) => [itemId, index]));
      items.sort((a, b) => (ranks.get(a._id) ?? -1) - (ranks.get(b._id) ?? -1));
      if (!items.some((item) => item._id === id) || !items.some((item) => item._id === targetId))
        throw new ApiError(404, 'task_not_found', 'One or both tasks were not found.');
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
    throw new ApiError(409, 'order_conflict', 'Task order changed. Please try again.');
  }

  private async mapTasks(items: TaskDocument[]): Promise<Task[]> {
    if (!items.length) return [];
    const schedules = await loadWeekSchedules(this.database, items[0].userId);
    const now = Date.now();
    return items.map((task) => {
      const schedule = task.week ? schedules.get(task.plan)?.get(task.week) : undefined;
      const weekEnd = schedule?.end ?? null;
      const mapped = {
        ...mapTask(task),
        weekStart: schedule?.start ?? null,
        weekEnd,
        effectiveDue: effectiveTaskDueDate(task.due, weekEnd),
      };
      return { ...mapped, status: calculateTaskStatus(mapped, now) };
    });
  }

  private async validateWeek(userId: string, task: Pick<TaskInput, 'plan' | 'week'>): Promise<void> {
    if (!task.week) return;
    const schedules = await loadWeekSchedules(this.database, userId);
    if (!schedules.get(task.plan)?.has(task.week))
      throw new ApiError(400, 'invalid_week', 'The selected week does not belong to this plan.');
  }

  async list(
    userId: string,
    page: number,
    limit: number,
    filters: { plan?: string; week?: string; weekId?: string; goalId?: string; order?: 'week-desc' } = {}
  ): Promise<TaskList> {
    const { goalId, plan, week, weekId, order } = filters;
    let planFilter: string | { $in: string[] } | undefined = plan;
    if (goalId) {
      const goal = await this.database
        .collection<Document & { _id: string; userId: string; title: string }>('goals')
        .findOne({ _id: goalId, userId });
      if (!goal) throw new ApiError(404, 'goal_not_found', 'Goal was not found.');
      const plans = await this.database
        .collection<Document & { userId: string; goal: string; name: string }>('plans')
        .find({ userId, goal: goal.title }, { projection: { name: 1 } })
        .toArray();
      const names = plans.map((item) => item.name);
      planFilter = { $in: plan !== undefined ? names.filter((name) => name === plan) : names };
    }
    const query = {
      userId,
      ...(planFilter !== undefined ? { plan: planFilter } : {}),
      ...(week !== undefined ? { week: weekId ? { $in: [week, weekId] } : week } : {}),
    };
    const planDoc =
      order === 'week-desc'
        ? await this.database
            .collection<Document & { _id: string; userId: string; name: string }>('plans')
            .findOne({ userId, name: plan })
        : null;
    const taskOrder = await this.database.collection<TaskOrder>('task_orders').findOne({ _id: userId });
    const itemsQuery =
      order === 'week-desc'
        ? this.tasks
            .aggregate<TaskDocument>(
              [
                { $match: query },
                {
                  $lookup: {
                    from: 'weeks',
                    let: { taskWeek: '$week' },
                    pipeline: [
                      {
                        $match: {
                          userId,
                          planId: planDoc?._id ?? '',
                          $expr: { $or: [{ $eq: ['$week', '$$taskWeek'] }, { $eq: ['$_id', '$$taskWeek'] }] },
                        },
                      },
                      { $project: { week: 1 } },
                      { $limit: 1 },
                    ],
                    as: '__matchingWeek',
                  },
                },
                { $set: {
                  __weekSort: { $ifNull: [{ $arrayElemAt: ['$__matchingWeek.week', 0] }, '$week'] },
                  __taskOrder: { $indexOfArray: [taskOrder?.ids ?? [], '$_id'] },
                } },
                { $sort: { __weekSort: -1, __taskOrder: 1, createdAt: -1, _id: -1 } },
                { $skip: (page - 1) * limit },
                { $limit: limit },
                { $unset: ['__weekSort', '__matchingWeek', '__taskOrder'] },
              ],
              { collation: { locale: 'en', numericOrdering: true } }
            )
            .toArray()
        : taskOrder
          ? this.tasks
              .aggregate<TaskDocument>([
                { $match: query },
                { $set: { __taskOrder: { $indexOfArray: [taskOrder.ids, '$_id'] } } },
                { $sort: { __taskOrder: 1, createdAt: -1, _id: -1 } },
                { $skip: (page - 1) * limit },
                { $limit: limit },
                { $unset: '__taskOrder' },
              ])
              .toArray()
          : this.tasks
              .find(query)
              .sort({ createdAt: -1, _id: -1 })
              .skip((page - 1) * limit)
              .limit(limit)
              .toArray();
    const [items, totalItems] = await Promise.all([itemsQuery, this.tasks.countDocuments(query)]);
    return {
      data: await this.mapTasks(items),
      meta: { page, limit, totalItems, totalPages: Math.max(1, Math.ceil(totalItems / limit)) },
    };
  }

  async findById(userId: string, id: string): Promise<Task | null> {
    const task = await this.tasks.findOne({ userId, _id: id });
    return task ? (await this.mapTasks([task]))[0] : null;
  }

  async create(userId: string, input: TaskInput): Promise<Task> {
    await this.validateWeek(userId, input);
    const now = new Date();
    const ratio = input.target > 0 ? (input.current / input.target) * 100 : 0;
    const task: TaskDocument = {
      _id: crypto.randomUUID(),
      userId,
      ...input,
      reachedAt: ratio >= input.successThreshold ? now.toISOString() : null,
      createdAt: now,
      updatedAt: now,
    };
    await this.tasks.insertOne(task);
    return (await this.mapTasks([task]))[0];
  }

  async update(userId: string, id: string, input: Partial<TaskInput>): Promise<Task | null> {
    const existing = await this.tasks.findOne({ userId, _id: id });
    if (!existing) return null;
    const next = { ...existing, ...input };
    if (input.plan !== undefined || input.week !== undefined) await this.validateWeek(userId, next);
    const wasReached = existing.target > 0 && (existing.current / existing.target) * 100 >= existing.successThreshold;
    const isReached = next.target > 0 && (next.current / next.target) * 100 >= next.successThreshold;
    const progressChanged =
      existing.current !== next.current ||
      existing.target !== next.target ||
      existing.successThreshold !== next.successThreshold;
    const manualStatus =
      input.manualStatus !== undefined
        ? input.manualStatus
        : isReached && progressChanged && existing.manualStatus !== 'Completed'
          ? null
          : (existing.manualStatus ?? null);
    const reachedAt = isReached
      ? wasReached && existing.target === next.target && existing.successThreshold === next.successThreshold
        ? (existing.reachedAt ?? new Date().toISOString())
        : new Date().toISOString()
      : null;
    const updatedAt = new Date();
    const result = await this.tasks.findOneAndUpdate(
      { userId, _id: id, updatedAt: existing.updatedAt },
      { $set: { ...input, manualStatus, reachedAt, updatedAt } },
      { returnDocument: 'after' }
    );
    if (!result) {
      const current = await this.tasks.findOne({ userId, _id: id });
      if (current)
        throw new ApiError(
          409,
          'concurrent_update',
          'Task changed while this update was being saved. Reload and retry.'
        );
      return null;
    }
    return (await this.mapTasks([result]))[0];
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const result = await this.tasks.deleteOne({ userId, _id: id });
    return result.deletedCount > 0;
  }
}
