import mongoose, { Schema, Types } from 'mongoose';
import { Proof } from './Advance.model';

// ---- the branch's fixed checklist, written by the main manager or an assistant ----
// The jobs the branch has. Nothing on it is due by itself: the manager picks from it what must be done on a day
// (a PriorityTask), and at check-out people tick anything on it they did.
export interface BranchTask {
    _id: Types.ObjectId;
    branchId: Types.ObjectId;
    title: string;
    active: boolean;            // false = deleted (its ticks stay in the history)
    createdBy: Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}

const branchTaskSchema = new Schema<BranchTask>(
    {
        branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
        title: { type: String, required: true },
        active: { type: Boolean, required: true, default: true },
        createdBy: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
    },
    { timestamps: true }
);
branchTaskSchema.index({ branchId: 1, active: 1 });

// ---- one tick: a checklist task done on a day, by someone working that day ----
export interface TaskDone {
    _id: Types.ObjectId;
    taskId: Types.ObjectId;
    branchId: Types.ObjectId;
    memberId: Types.ObjectId;
    shiftId: Types.ObjectId;
    day: Date;                  // the Seoul day the shift started, at midnight
    at: Date;                   // Seoul wall-clock
}

const taskDoneSchema = new Schema<TaskDone>({
    taskId: { type: Schema.Types.ObjectId, ref: 'BranchTask', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    memberId: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
    shiftId: { type: Schema.Types.ObjectId, ref: 'Attendance', required: true },
    day: { type: Date, required: true },
    at: { type: Date, required: true },
});
// the first tick of the day counts; a second one is refused
taskDoneSchema.index({ taskId: 1, day: 1 }, { unique: true });
taskDoneSchema.index({ branchId: 1, day: 1 });
taskDoneSchema.index({ shiftId: 1 });

// ---- work outside the checklist ----
// ASSIGNED: a manager asked one person to do something (OPEN until they report it done)
// SELF:     someone did something without being asked and told the managers
export type ExtraKind = 'ASSIGNED' | 'SELF';

export interface ExtraTask {
    _id: Types.ObjectId;
    kind: ExtraKind;
    branchId: Types.ObjectId;
    memberId: Types.ObjectId;
    title?: string;             // what the manager asked (ASSIGNED), or the checklist task done on one's own (SELF)
    assignedBy?: Types.ObjectId;
    status: 'OPEN' | 'DONE';
    proof?: Proof;              // the comment and/or photo sent when done
    doneAt?: Date;
    thankedBy?: Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}

const proofSchema = new Schema<Proof>(
    {
        kind: { type: String, enum: ['PHOTO', 'DOCUMENT', 'TEXT'], required: true },
        fileId: String,
        text: String,
        at: { type: Date, required: true },
    },
    { _id: false }
);

const extraTaskSchema = new Schema<ExtraTask>(
    {
        kind: { type: String, enum: ['ASSIGNED', 'SELF'], required: true },
        branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
        memberId: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
        title: String,
        assignedBy: { type: Schema.Types.ObjectId, ref: 'Member' },
        status: { type: String, enum: ['OPEN', 'DONE'], required: true },
        proof: proofSchema,
        doneAt: Date,
        thankedBy: { type: Schema.Types.ObjectId, ref: 'Member' },
    },
    { timestamps: true }
);
extraTaskSchema.index({ memberId: 1, status: 1 });
extraTaskSchema.index({ branchId: 1, status: 1 });
extraTaskSchema.index({ branchId: 1, doneAt: 1 });

// ---- a task the manager wants done on a day, by whoever works then (nobody is named) ----
// OPEN until someone working at the branch ticks it; not done on its day, it stays open (overdue) until done or removed
export interface PriorityTask {
    _id: Types.ObjectId;
    branchId: Types.ObjectId;
    title: string;
    taskId?: Types.ObjectId;    // the checklist task the manager picked for that day; absent = written by hand
    day: Date;                  // the Seoul day it is for, at midnight
    createdBy: Types.ObjectId;
    status: 'OPEN' | 'DONE' | 'REMOVED';
    doneBy?: Types.ObjectId;
    doneDay?: Date;             // the shift day it was done on
    doneAt?: Date;
    shiftId?: Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}

const priorityTaskSchema = new Schema<PriorityTask>(
    {
        branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
        title: { type: String, required: true },
        taskId: { type: Schema.Types.ObjectId, ref: 'BranchTask' },
        day: { type: Date, required: true },
        createdBy: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
        status: { type: String, enum: ['OPEN', 'DONE', 'REMOVED'], required: true, default: 'OPEN' },
        doneBy: { type: Schema.Types.ObjectId, ref: 'Member' },
        doneDay: Date,
        doneAt: Date,
        shiftId: { type: Schema.Types.ObjectId, ref: 'Attendance' },
    },
    { timestamps: true }
);
priorityTaskSchema.index({ branchId: 1, status: 1, day: 1 });
priorityTaskSchema.index({ shiftId: 1 });

export const PriorityTaskModel = mongoose.model<PriorityTask>('PriorityTask', priorityTaskSchema);
export const BranchTaskModel = mongoose.model<BranchTask>('BranchTask', branchTaskSchema);
export const TaskDoneModel = mongoose.model<TaskDone>('TaskDone', taskDoneSchema);
export const ExtraTaskModel = mongoose.model<ExtraTask>('ExtraTask', extraTaskSchema);
