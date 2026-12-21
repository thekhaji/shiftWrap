import mongoose, { Schema, Types } from 'mongoose';

// REQUESTED: the manager asked a boss to give an employee an advance
// SENT:      the boss sent the money and its proof; the employee has to confirm receiving it
// DISPUTED:  the employee says the money did not arrive; the boss can send the proof again
// ACTIVE:    the employee confirmed: the advance is owed until accepted repayments cover it
// REPAID:    accepted repayments add up to the amount
// REJECTED:  the boss turned the request down
export type AdvanceStatus = 'REQUESTED' | 'SENT' | 'DISPUTED' | 'ACTIVE' | 'REPAID' | 'REJECTED';
export type RepaymentStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED';

// a screenshot (photo or file) and/or the words sent as proof of a transfer
export interface Proof {
    kind: 'PHOTO' | 'DOCUMENT' | 'TEXT';
    fileId?: string;
    text?: string;
    at: Date;
}

export interface Repayment {
    _id: Types.ObjectId;
    amount: number;
    proof: Proof;
    status: RepaymentStatus;
    createdAt: Date;
    decidedAt?: Date;
    rejectReason?: string;
}

export interface Advance {
    _id: Types.ObjectId;
    memberId: Types.ObjectId;      // the employee who gets the money
    branchId: Types.ObjectId;      // the employee's branch when it was requested
    requestedBy: Types.ObjectId;   // the manager who asked
    bossId: Types.ObjectId;        // the boss who lends it, and the only one the employee repays
    amount: number;
    reason?: string;
    status: AdvanceStatus;
    sendProof?: Proof;
    rejectReason?: string;
    receivedAt?: Date;
    repaidAt?: Date;
    bossNotifiedAt?: Date;        // last time the boss was told something waits for them; told again every 24 hours
    repayments: Repayment[];
    createdAt: Date;
    updatedAt: Date;
}

const proofSchema = new Schema(
    {
        kind: { type: String, enum: ['PHOTO', 'DOCUMENT', 'TEXT'], required: true },
        fileId: { type: String },
        text: { type: String },
        at: { type: Date, required: true },
    },
    { _id: false }
);

const repaymentSchema = new Schema(
    {
        amount: { type: Number, required: true },
        proof: { type: proofSchema, required: true },
        status: { type: String, enum: ['PENDING', 'ACCEPTED', 'REJECTED'], default: 'PENDING' },
        createdAt: { type: Date, required: true },
        decidedAt: { type: Date },
        rejectReason: { type: String },
    }
);

const advanceSchema = new Schema(
    {
        memberId: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
        branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
        requestedBy: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
        bossId: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
        amount: { type: Number, required: true },
        reason: { type: String },
        status: { type: String, enum: ['REQUESTED', 'SENT', 'DISPUTED', 'ACTIVE', 'REPAID', 'REJECTED'], default: 'REQUESTED' },
        sendProof: { type: proofSchema },
        rejectReason: { type: String },
        receivedAt: { type: Date },
        repaidAt: { type: Date },
        bossNotifiedAt: { type: Date },
        repayments: { type: [repaymentSchema], default: [] },
    },
    { timestamps: true }
);

advanceSchema.index({ memberId: 1, status: 1 });
advanceSchema.index({ bossId: 1, status: 1 });

export default mongoose.model<Advance>('Advance', advanceSchema);
