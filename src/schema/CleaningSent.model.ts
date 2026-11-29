import mongoose, { Schema, Types } from 'mongoose';

// One send of a weekly cleaning deck to the cleaning group: which of the three decks, by whom, when.
// A deck sent twice is two records; the admin screen shows the latest.
const cleaningSentSchema = new Schema(
    {
        branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
        weekStart: { type: Date, required: true },   // Monday 00:00 Seoul, "Seoul labeled as UTC" like the photos
        deck: { type: String, enum: ['OTHERS', 'OFFICE', 'HOME'], required: true },
        sentBy: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
        sentByName: { type: String, required: true },   // snapshot
        pairCount: { type: Number, required: true },
    },
    { timestamps: true }   // createdAt is the moment it was sent
);

cleaningSentSchema.index({ weekStart: 1, branchId: 1, deck: 1 });

export type CleaningDeck = 'OTHERS' | 'OFFICE' | 'HOME';

export interface CleaningSent {
    _id: Types.ObjectId;
    branchId: Types.ObjectId;
    weekStart: Date;
    deck: CleaningDeck;
    sentBy: Types.ObjectId;
    sentByName: string;
    pairCount: number;
    createdAt: Date;
}

export default mongoose.model<CleaningSent>('CleaningSent', cleaningSentSchema);
