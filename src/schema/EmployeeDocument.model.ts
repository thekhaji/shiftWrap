import mongoose, { Schema, Types } from 'mongoose';
import { DOC_KINDS, DocKind } from '../libs/utils/documents';

// One file of a paper: a side of the ID card, or the whole work permit / health check-up.
// The file itself is on the server, in the uploads folder; `path` is where inside it.
export interface DocFile {
    part: 'front' | 'back' | 'file';
    path: string;
    mime: string;
}

// An employee's ID card, work permit or health check-up: one per kind, a new upload replaces it.
export interface EmployeeDocument {
    _id: Types.ObjectId;
    memberId: Types.ObjectId;
    kind: DocKind;
    files: DocFile[];
    expiresAt: Date;            // the last day it is valid, a Seoul day at midnight
    remindedDays?: number;      // the last reminder sent for this end date: 30, 7 or 0
    createdAt: Date;
    updatedAt: Date;
}

const docFileSchema = new Schema<DocFile>({
    part: { type: String, enum: ['front', 'back', 'file'], required: true },
    path: { type: String, required: true },
    mime: { type: String, required: true },
}, { _id: false });

const employeeDocumentSchema = new Schema<EmployeeDocument>(
    {
        memberId: { type: Schema.Types.ObjectId, ref: 'Member', required: true },
        kind: { type: String, enum: DOC_KINDS, required: true },
        files: { type: [docFileSchema], required: true },
        expiresAt: { type: Date, required: true },
        remindedDays: { type: Number },
    },
    { timestamps: true }
);
employeeDocumentSchema.index({ memberId: 1, kind: 1 }, { unique: true });
employeeDocumentSchema.index({ expiresAt: 1 });

export default mongoose.model<EmployeeDocument>('EmployeeDocument', employeeDocumentSchema);
