import { Types } from 'mongoose';
import BranchModel from '../../schema/Branch.model';

// does this branch have access to at least one Express branch? Only then its managers see the Express button
export async function branchHasExpress(branchId?: Types.ObjectId): Promise<boolean> {
    if (!branchId) return false;
    return !!(await BranchModel.exists({ _id: branchId, expressSupplierIds: { $exists: true, $not: { $size: 0 } } }));
}

// a guest restaurant the admin removed: it no longer orders, and its owner no longer submits Express reports
export async function branchIsRemovedGuest(branchId?: Types.ObjectId): Promise<boolean> {
    if (!branchId) return false;
    return !!(await BranchModel.exists({ _id: branchId, guest: true, guestRemoved: true }));
}

// is this branch a guest restaurant (not one of ours)?
export async function branchIsGuest(branchId?: Types.ObjectId): Promise<boolean> {
    if (!branchId) return false;
    return !!(await BranchModel.exists({ _id: branchId, guest: true }));
}
