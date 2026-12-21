import { Types } from 'mongoose';
import AdvanceModel, { Advance, AdvanceStatus, Proof } from '../schema/Advance.model';
import { remainingOf } from '../libs/utils/advanceMath';

const WAITING_FOR_BOSS = {
    $or: [{ status: { $in: ['REQUESTED', 'DISPUTED'] as AdvanceStatus[] } }, { status: 'ACTIVE' as AdvanceStatus, 'repayments.status': 'PENDING' as const }],
};

// Every change is one conditional update, so a double tap or an old button can't move an advance twice.
class AdvanceService {

    async create(data: { memberId: Types.ObjectId; branchId: Types.ObjectId; requestedBy: Types.ObjectId; bossId: Types.ObjectId; amount: number; reason?: string }): Promise<Advance> {
        const doc = await AdvanceModel.create({ ...data, status: 'REQUESTED', bossNotifiedAt: new Date() });
        return doc.toObject() as Advance;
    }

    async getById(id: string | Types.ObjectId): Promise<Advance | null> {
        if (!Types.ObjectId.isValid(id)) return null;
        return AdvanceModel.findById(id).lean<Advance>();
    }

    // the boss sent the money (first time, or again after the employee said it did not arrive)
    async markSent(id: Types.ObjectId, bossId: Types.ObjectId, proof: Proof): Promise<Advance | null> {
        return AdvanceModel.findOneAndUpdate(
            { _id: id, bossId, status: { $in: ['REQUESTED', 'DISPUTED'] } },
            { $set: { status: 'SENT', sendProof: proof } },
            { new: true }
        ).lean<Advance>();
    }

    async reject(id: Types.ObjectId, bossId: Types.ObjectId, reason: string): Promise<Advance | null> {
        return AdvanceModel.findOneAndUpdate(
            { _id: id, bossId, status: 'REQUESTED' },
            { $set: { status: 'REJECTED', rejectReason: reason } },
            { new: true }
        ).lean<Advance>();
    }

    // the employee answers whether the money arrived
    async confirmReceived(id: Types.ObjectId, memberId: Types.ObjectId, received: boolean): Promise<Advance | null> {
        return AdvanceModel.findOneAndUpdate(
            { _id: id, memberId, status: 'SENT' },
            { $set: received ? { status: 'ACTIVE', receivedAt: new Date() } : { status: 'DISPUTED', bossNotifiedAt: new Date() } },
            { new: true }
        ).lean<Advance>();
    }

    // one repayment waits for the boss at a time
    async addRepayment(id: Types.ObjectId, memberId: Types.ObjectId, amount: number, proof: Proof): Promise<Advance | null> {
        const advance = await AdvanceModel.findOne({ _id: id, memberId, status: 'ACTIVE' }).lean<Advance>();
        if (!advance || amount > remainingOf(advance)) return null;
        return AdvanceModel.findOneAndUpdate(
            { _id: id, memberId, status: 'ACTIVE', 'repayments.status': { $ne: 'PENDING' } },
            { $push: { repayments: { amount, proof, status: 'PENDING', createdAt: new Date() } }, $set: { bossNotifiedAt: new Date() } },
            { new: true }
        ).lean<Advance>();
    }

    // the boss accepts a repayment; once accepted ones cover the amount the advance is REPAID
    async acceptRepayment(id: Types.ObjectId, repaymentId: Types.ObjectId, bossId: Types.ObjectId): Promise<Advance | null> {
        const updated = await AdvanceModel.findOneAndUpdate(
            { _id: id, bossId, status: 'ACTIVE', repayments: { $elemMatch: { _id: repaymentId, status: 'PENDING' } } },
            { $set: { 'repayments.$.status': 'ACCEPTED', 'repayments.$.decidedAt': new Date() } },
            { new: true }
        ).lean<Advance>();
        if (!updated || remainingOf(updated) > 0) return updated;
        const repaid = await AdvanceModel.findOneAndUpdate(
            { _id: id, status: 'ACTIVE' },
            { $set: { status: 'REPAID', repaidAt: new Date() } },
            { new: true }
        ).lean<Advance>();
        return repaid ?? updated;
    }

    async rejectRepayment(id: Types.ObjectId, repaymentId: Types.ObjectId, bossId: Types.ObjectId, reason: string): Promise<Advance | null> {
        return AdvanceModel.findOneAndUpdate(
            { _id: id, bossId, status: 'ACTIVE', repayments: { $elemMatch: { _id: repaymentId, status: 'PENDING' } } },
            { $set: { 'repayments.$.status': 'REJECTED', 'repayments.$.decidedAt': new Date(), 'repayments.$.rejectReason': reason } },
            { new: true }
        ).lean<Advance>();
    }

    // what the employee still owes
    async getActiveForMember(memberId: Types.ObjectId): Promise<Advance[]> {
        return AdvanceModel.find({ memberId, status: 'ACTIVE' }).sort({ createdAt: 1 }).lean<Advance[]>();
    }

    // what the boss lent and is still owed
    async getActiveForBoss(bossId: Types.ObjectId): Promise<Advance[]> {
        return AdvanceModel.find({ bossId, status: 'ACTIVE' }).sort({ createdAt: 1 }).lean<Advance[]>();
    }

    // the menu shows the Advances button only to the employee and the boss of an advance that is still owed
    async hasActive(memberId: Types.ObjectId): Promise<boolean> {
        return !!(await AdvanceModel.exists({ status: 'ACTIVE', $or: [{ memberId }, { bossId: memberId }] }));
    }

    // what waits for the boss: requests to answer, money the employee did not receive, repayments to check
    async getWaitingForBoss(bossId: Types.ObjectId): Promise<Advance[]> {
        return AdvanceModel.find({ bossId, ...WAITING_FOR_BOSS }).sort({ createdAt: 1 }).lean<Advance[]>();
    }

    // still waiting for the boss, last told before the cutoff. Each one is claimed (its time moved to now) before
    // it is returned, so a restart or a second instance can't send the same reminder twice. Nothing is cancelled.
    async claimDueReminders(cutoff: Date): Promise<Advance[]> {
        const due = await AdvanceModel.find({
            ...WAITING_FOR_BOSS,
            $and: [{ $or: [{ bossNotifiedAt: { $lt: cutoff } }, { bossNotifiedAt: { $exists: false } }] }],
        }).lean<Advance[]>();
        const claimed: Advance[] = [];
        for (const a of due) {
            const won = await AdvanceModel.updateOne(
                { _id: a._id, bossNotifiedAt: a.bossNotifiedAt ?? { $exists: false } },
                { $set: { bossNotifiedAt: new Date() } }
            );
            if (won.modifiedCount === 1) claimed.push(a);
        }
        return claimed;
    }
}

export default AdvanceService;
