import mongoose, { Schema, Types } from 'mongoose';

// The main manager checked the branch's Express deliveries of a month, fixed wrong received quantities, and submitted.
// No one approves it: the boss's Express report shows it as confirmed by the manager.
export interface ExpressSubmission {
    _id: Types.ObjectId;
    branchId: Types.ObjectId;
    year: number;
    month: number;
    submittedAt?: Date;        // Seoul wall-clock labeled as UTC, like receivedAt; unset = only reminded so far
    submittedBy?: Types.ObjectId;
    changeLines: string[];     // what the manager corrected, for the record
    remindedOn?: string;       // YYYY-MM-DD of the last reminder: one a day
}

const expressSubmissionSchema = new Schema(
    {
        branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
        year: { type: Number, required: true },
        month: { type: Number, required: true },
        submittedAt: { type: Date },
        submittedBy: { type: Schema.Types.ObjectId, ref: 'Member' },
        changeLines: { type: [String], default: [] },
        remindedOn: { type: String },
    },
    { timestamps: true }
);

expressSubmissionSchema.index({ branchId: 1, year: 1, month: 1 }, { unique: true });

export default mongoose.model<ExpressSubmission>('ExpressSubmission', expressSubmissionSchema);
