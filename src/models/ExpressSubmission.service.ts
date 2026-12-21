import { Types } from 'mongoose';
import ExpressSubmissionModel, { ExpressSubmission } from '../schema/ExpressSubmission.model';

class ExpressSubmissionService {

    async get(branchId: Types.ObjectId, year: number, month: number): Promise<ExpressSubmission | null> {
        return ExpressSubmissionModel.findOne({ branchId, year, month }).lean<ExpressSubmission>();
    }

    // submitting again replaces the earlier submission
    async submit(branchId: Types.ObjectId, year: number, month: number, by: Types.ObjectId, at: Date, changeLines: string[]): Promise<void> {
        await ExpressSubmissionModel.updateOne(
            { branchId, year, month },
            { $set: { submittedAt: at, submittedBy: by }, $push: { changeLines: { $each: changeLines } } },
            { upsert: true }
        );
    }

    // true once per branch, month and day: a restart or a second instance can't remind twice
    async claimReminder(branchId: Types.ObjectId, year: number, month: number, day: string): Promise<boolean> {
        try {
            const res = await ExpressSubmissionModel.updateOne(
                { branchId, year, month, remindedOn: { $ne: day } },
                { $set: { remindedOn: day } },
                { upsert: true }
            );
            return res.modifiedCount + res.upsertedCount === 1;
        } catch (err: any) {
            if (err?.code === 11000) return false;   // already reminded today: the upsert hit the existing record
            throw err;
        }
    }
}

export default ExpressSubmissionService;
