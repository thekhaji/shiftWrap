import { Types } from 'mongoose';
import { BranchTask, BranchTaskModel, ExtraTask, ExtraTaskModel, PriorityTask, PriorityTaskModel, TaskDone, TaskDoneModel } from '../schema/Task.model';
import { Proof } from '../schema/Advance.model';
import { nowInSeoul } from '../libs/utils/time';

const oid = (id: string | Types.ObjectId) => (typeof id === 'string' ? new Types.ObjectId(id) : id);
const validId = (id: string) => Types.ObjectId.isValid(id);

class TaskService {
    // ---------- the fixed checklist ----------

    // in the order they were added
    async listTasks(branchId: Types.ObjectId): Promise<BranchTask[]> {
        return BranchTaskModel.find({ branchId, active: true }).sort({ createdAt: 1 }).lean<BranchTask[]>();
    }

    async countTasks(branchId: Types.ObjectId): Promise<number> {
        return BranchTaskModel.countDocuments({ branchId, active: true });
    }

    async getTask(id: string): Promise<BranchTask | null> {
        if (!validId(id)) return null;
        return BranchTaskModel.findOne({ _id: id, active: true }).lean<BranchTask>();
    }

    async addTask(branchId: Types.ObjectId, title: string, createdBy: Types.ObjectId): Promise<BranchTask> {
        return (await BranchTaskModel.create({ branchId, title, createdBy })).toObject();
    }

    // every change is scoped to the manager's branch: a task id from a button is client-controlled
    async removeTask(id: string, branchId: Types.ObjectId): Promise<BranchTask | null> {
        if (!validId(id)) return null;
        return BranchTaskModel.findOneAndUpdate({ _id: id, branchId, active: true }, { $set: { active: false } }, { new: true }).lean<BranchTask>();
    }

    // ---------- ticks ----------

    // the first tick of the day wins; null when someone already ticked it that day
    async tick(task: BranchTask, memberId: Types.ObjectId, shiftId: Types.ObjectId, day: Date): Promise<TaskDone | null> {
        try {
            const done = await TaskDoneModel.create({ taskId: task._id, branchId: task.branchId, memberId, shiftId, day, at: nowInSeoul() });
            return done.toObject();
        } catch (err: any) {
            if (err.code === 11000) return null;
            throw err;
        }
    }

    async doneOn(branchId: Types.ObjectId, day: Date): Promise<TaskDone[]> {
        return TaskDoneModel.find({ branchId, day }).lean<TaskDone[]>();
    }

    async doneInShift(shiftId: Types.ObjectId): Promise<TaskDone[]> {
        return TaskDoneModel.find({ shiftId }).sort({ at: 1 }).lean<TaskDone[]>();
    }

    // the latest tick of each task, for "when needed" tasks: when was it last done, and by whom
    async lastDone(taskIds: Types.ObjectId[]): Promise<Map<string, TaskDone>> {
        if (taskIds.length === 0) return new Map();
        const rows = await TaskDoneModel.aggregate<{ _id: Types.ObjectId; last: TaskDone }>([
            { $match: { taskId: { $in: taskIds } } },
            { $sort: { day: -1, at: -1 } },
            { $group: { _id: '$taskId', last: { $first: '$$ROOT' } } },
        ]);
        return new Map(rows.map(r => [r._id.toString(), r.last]));
    }

    // ---------- priority tasks: for a day, for whoever works then ----------

    // a checklist task already asked for (and still open) on that day is not added twice: null then
    async addPriority(branchId: Types.ObjectId, title: string, day: Date, createdBy: Types.ObjectId, taskId?: Types.ObjectId): Promise<PriorityTask | null> {
        if (taskId && await PriorityTaskModel.exists({ branchId, taskId, day, status: 'OPEN' })) return null;
        return (await PriorityTaskModel.create({ branchId, title, day, createdBy, taskId })).toObject();
    }

    async getPriority(id: string): Promise<PriorityTask | null> {
        if (!validId(id)) return null;
        return PriorityTaskModel.findById(id).lean<PriorityTask>();
    }

    // what a working day shows: open ones due that day or earlier (overdue), and the ones done that day
    async priorityForDay(branchId: Types.ObjectId, day: Date): Promise<PriorityTask[]> {
        return PriorityTaskModel.find({
            branchId,
            $or: [{ status: 'OPEN', day: { $lte: day } }, { status: 'DONE', doneDay: day }],
        }).sort({ day: 1, createdAt: 1 }).lean<PriorityTask[]>();
    }

    // still to come: open and for a later day
    async upcomingPriority(branchId: Types.ObjectId, after: Date): Promise<PriorityTask[]> {
        return PriorityTaskModel.find({ branchId, status: 'OPEN', day: { $gt: after } }).sort({ day: 1, createdAt: 1 }).lean<PriorityTask[]>();
    }

    // the first person working at the branch on (or after) its day; null if already done or removed
    async tickPriority(id: string, branchId: Types.ObjectId, memberId: Types.ObjectId, shiftId: Types.ObjectId, day: Date): Promise<PriorityTask | null> {
        if (!validId(id)) return null;
        return PriorityTaskModel.findOneAndUpdate(
            { _id: id, branchId, status: 'OPEN', day: { $lte: day } },
            { $set: { status: 'DONE', doneBy: memberId, doneDay: day, doneAt: nowInSeoul(), shiftId } },
            { new: true }
        ).lean<PriorityTask>();
    }

    async removePriority(id: string, branchId: Types.ObjectId): Promise<PriorityTask | null> {
        if (!validId(id)) return null;
        return PriorityTaskModel.findOneAndUpdate({ _id: id, branchId, status: 'OPEN' }, { $set: { status: 'REMOVED' } }, { new: true }).lean<PriorityTask>();
    }

    async priorityDoneInShift(shiftId: Types.ObjectId): Promise<PriorityTask[]> {
        return PriorityTaskModel.find({ shiftId, status: 'DONE' }).sort({ doneAt: 1 }).lean<PriorityTask[]>();
    }

    // ---------- tasks given by a manager, and work reported without being asked ----------

    async assign(branchId: Types.ObjectId, memberId: Types.ObjectId, title: string, assignedBy: Types.ObjectId): Promise<ExtraTask> {
        return (await ExtraTaskModel.create({ kind: 'ASSIGNED', branchId, memberId, title, assignedBy, status: 'OPEN' })).toObject();
    }

    async getExtra(id: string): Promise<ExtraTask | null> {
        if (!validId(id)) return null;
        return ExtraTaskModel.findById(id).lean<ExtraTask>();
    }

    async openAssignedFor(memberId: Types.ObjectId): Promise<ExtraTask[]> {
        return ExtraTaskModel.find({ kind: 'ASSIGNED', memberId, status: 'OPEN' }).sort({ createdAt: 1 }).lean<ExtraTask[]>();
    }

    async openAssignedInBranch(branchId: Types.ObjectId): Promise<ExtraTask[]> {
        return ExtraTaskModel.find({ kind: 'ASSIGNED', branchId, status: 'OPEN' }).sort({ createdAt: 1 }).lean<ExtraTask[]>();
    }

    // only the person it was given to, and only once
    async completeAssigned(id: string, memberId: Types.ObjectId, proof?: Proof): Promise<ExtraTask | null> {
        if (!validId(id)) return null;
        return ExtraTaskModel.findOneAndUpdate(
            { _id: id, kind: 'ASSIGNED', memberId, status: 'OPEN' },
            { $set: { status: 'DONE', doneAt: nowInSeoul(), ...(proof ? { proof } : {}) } },
            { new: true }
        ).lean<ExtraTask>();
    }

    // title: the checklist task they did on their own; without one, the proof says what they did
    async reportSelf(branchId: Types.ObjectId, memberId: Types.ObjectId, proof?: Proof, title?: string): Promise<ExtraTask> {
        return (await ExtraTaskModel.create({ kind: 'SELF', branchId, memberId, status: 'DONE', title, proof, doneAt: nowInSeoul() })).toObject();
    }

    // the first manager's 👍 counts; null if someone already thanked
    async thank(id: string, branchId: Types.ObjectId, by: Types.ObjectId): Promise<ExtraTask | null> {
        if (!validId(id)) return null;
        return ExtraTaskModel.findOneAndUpdate(
            { _id: id, branchId, status: 'DONE', thankedBy: { $exists: false } },
            { $set: { thankedBy: by } },
            { new: true }
        ).lean<ExtraTask>();
    }

    // finished on or after `from` (Seoul wall-clock): today's extra work for the manager's view
    async doneExtrasSince(branchId: Types.ObjectId, from: Date): Promise<ExtraTask[]> {
        return ExtraTaskModel.find({ branchId, status: 'DONE', doneAt: { $gte: from } }).sort({ doneAt: 1 }).lean<ExtraTask[]>();
    }
}

export { oid };
export default TaskService;
