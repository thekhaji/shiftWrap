import { Types } from 'mongoose';
import CleaningPairModel from '../schema/CleaningPair.model';
import CleaningDoneModel from '../schema/CleaningDone.model';
import { CleaningPair, CleaningPairInput, CleaningDone } from '../libs/types/cleaning';
import { CleaningPlace, CLEANING_OTHERS } from '../libs/enums/cleaning.enum';
import CleaningSentModel, { CleaningDeck, CleaningSent } from '../schema/CleaningSent.model';

export const DECK_PLACES: Record<CleaningDeck, CleaningPlace[]> = {
    OTHERS: CLEANING_OTHERS,
    OFFICE: [CleaningPlace.OFFICE],
    HOME: [CleaningPlace.HOME],
};

class CleaningService {
    private readonly pairModel = CleaningPairModel;
    private readonly doneModel = CleaningDoneModel;

    async addPair(input: CleaningPairInput): Promise<CleaningPair> {
        const pair = await this.pairModel.create(input);
        return pair.toObject() as CleaningPair;
    }

    async getPairs(branchId: Types.ObjectId, weekStart: Date, place?: CleaningPlace | CleaningPlace[]): Promise<CleaningPair[]> {
        return this.pairModel
            .find({ branchId, weekStart, ...(place ? { place: Array.isArray(place) ? { $in: place } : place } : {}) })
            .sort({ createdAt: 1 })
            .lean<CleaningPair[]>();
    }

    async markDone(branchId: Types.ObjectId, memberId: Types.ObjectId, memberName: string, weekStart: Date): Promise<void> {
        await this.doneModel.updateOne(
            { memberId, weekStart },
            { $set: { branchId, memberName } },
            { upsert: true }
        );
    }

    async isDone(memberId: Types.ObjectId, weekStart: Date): Promise<boolean> {
        return !!(await this.doneModel.exists({ memberId, weekStart }));
    }

    async recordSent(input: { branchId: Types.ObjectId; weekStart: Date; deck: CleaningDeck; sentBy: Types.ObjectId; sentByName: string; pairCount: number }): Promise<void> {
        await CleaningSentModel.create(input);
    }

    // every deck sent in a week, latest first
    async getSentForWeek(weekStart: Date): Promise<CleaningSent[]> {
        return CleaningSentModel.find({ weekStart }).sort({ createdAt: -1 }).lean<CleaningSent[]>();
    }

    // photo pairs of the week, by branch and place
    async getPairsForWeek(weekStart: Date): Promise<CleaningPair[]> {
        return this.pairModel.find({ weekStart }).lean<CleaningPair[]>();
    }

    async getDoneForWeek(weekStart: Date): Promise<CleaningDone[]> {
        return this.doneModel.find({ weekStart }).sort({ createdAt: 1 }).lean<CleaningDone[]>();
    }

    async getDone(branchId: Types.ObjectId, weekStart: Date): Promise<CleaningDone[]> {
        return this.doneModel.find({ branchId, weekStart }).sort({ createdAt: 1 }).lean<CleaningDone[]>();
    }
}

export default CleaningService;
