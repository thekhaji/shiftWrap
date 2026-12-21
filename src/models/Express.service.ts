import { Types } from 'mongoose';
import BranchModel from '../schema/Branch.model';
import ExpressProductModel from '../schema/ExpressProduct.model';
import ExpressOrderModel from '../schema/ExpressOrder.model';
import { Branch } from '../libs/types/branch';
import { ExpressOrder, ExpressOrderItem, ExpressProduct, QtyItem } from '../libs/types/express';
import { ExpressOrderStatus, ExpressType } from '../libs/enums/express.enum';
import { monthRange } from '../libs/utils/date';
import { nowInSeoul } from '../libs/utils/time';
import { MAX_QTY } from '../libs/utils/expressMath';

type Id = Types.ObjectId;
const asId = (id: string | Id) => (typeof id === 'string' ? new Types.ObjectId(id) : id);

class ExpressService {
    // ---------------- branches: which one is Taksim / Troy, who may order from whom ----------------

    async getExpressBranches(): Promise<Branch[]> {
        return BranchModel.find({ express: { $exists: true } }).lean<Branch[]>();
    }

    async getBranchByType(type: ExpressType): Promise<Branch | null> {
        return BranchModel.findOne({ express: type }).lean<Branch>();
    }

    // one branch per type: the answer says who already holds it
    async setType(branchId: Id, type: ExpressType): Promise<{ ok: true } | { ok: false; takenBy: Branch }> {
        const taken = await BranchModel.findOne({ express: type, _id: { $ne: branchId } }).lean<Branch>();
        if (taken) return { ok: false, takenBy: taken };
        try {
            // an Express branch sends products, it does not order them
            await BranchModel.updateOne({ _id: branchId }, { $set: { express: type }, $unset: { expressSupplierIds: '' } });
        } catch (err: any) {
            if (err.code === 11000) {   // two admins at once: the unique index decides
                const holder = await BranchModel.findOne({ express: type }).lean<Branch>();
                if (holder) return { ok: false, takenBy: holder };
            }
            throw err;
        }
        return { ok: true };
    }

    // false = other branches still order from it, so it cannot stop being an Express branch
    async clearType(branchId: Id): Promise<boolean> {
        if (await BranchModel.exists({ expressSupplierIds: branchId })) return false;
        await BranchModel.updateOne({ _id: branchId }, { $unset: { express: '', expressGroupId: '' } });
        return true;
    }

    // give a branch access to one Express branch, or take it away; access to both is allowed
    async setSupplier(branchId: Id, supplierId: Id, granted: boolean): Promise<boolean> {
        if (!granted) {
            await BranchModel.updateOne({ _id: branchId }, { $pull: { expressSupplierIds: supplierId } });
            return true;
        }
        const supplier = await BranchModel.findOne({ _id: supplierId, express: { $exists: true } }).lean<Branch>();
        const branch = await BranchModel.findOne({ _id: branchId, express: { $exists: false } }).lean<Branch>();
        if (!supplier || !branch) return false;
        await BranchModel.updateOne({ _id: branchId }, { $addToSet: { expressSupplierIds: supplierId } });
        return true;
    }

    // branches had one supplier (expressSupplierId) before they could have both: move it into the list
    async migrateSuppliers(): Promise<void> {
        const legacy = await BranchModel.collection.find({ expressSupplierId: { $exists: true } }).toArray();
        for (const b of legacy) {
            await BranchModel.collection.updateOne(
                { _id: b._id },
                { $addToSet: { expressSupplierIds: b.expressSupplierId }, $unset: { expressSupplierId: '' } },
            );
        }
    }

    // the Express branches (with their type) a branch may order from
    async getSuppliersOf(branch: Branch): Promise<Branch[]> {
        if (!branch.expressSupplierIds?.length) return [];
        return BranchModel.find({ _id: { $in: branch.expressSupplierIds }, express: { $exists: true } }).sort({ express: 1 }).lean<Branch[]>();
    }

    // branches that can still be made an Express branch: not Express, and not ordering from one
    async getCandidates(): Promise<Branch[]> {
        return BranchModel.find({
            express: { $exists: false },
            guest: { $ne: true },
            $or: [{ expressSupplierIds: { $exists: false } }, { expressSupplierIds: { $size: 0 } }],
        }).sort({ name: 1 }).lean<Branch[]>();
    }

    async getBranchesWithoutExpress(): Promise<Branch[]> {
        return BranchModel.find({ express: { $exists: false }, guest: { $ne: true } }).sort({ name: 1 }).lean<Branch[]>();
    }

    async setGroup(branchId: Id, chatId: number | null): Promise<boolean> {
        const res = chatId === null
            ? await BranchModel.updateOne({ _id: branchId, express: { $exists: true } }, { $unset: { expressGroupId: '' } })
            : await BranchModel.updateOne({ _id: branchId, express: { $exists: true } }, { $set: { expressGroupId: chatId } });
        return res.matchedCount > 0;
    }

    async getOrderingBranches(supplierId: Id): Promise<Branch[]> {
        return BranchModel.find({ expressSupplierIds: supplierId }).sort({ name: 1 }).lean<Branch[]>();
    }

    // for the report: branches that can order now, and any branch (a removed guest too) with confirmed orders
    async getReportBranches(supplierId: Id): Promise<Branch[]> {
        const ids = await ExpressOrderModel.distinct('orderBranchId', { supplierBranchId: supplierId, status: ExpressOrderStatus.RECEIVED });
        return BranchModel.find({ $or: [{ expressSupplierIds: supplierId }, { _id: { $in: ids } }] }).sort({ name: 1 }).lean<Branch[]>();
    }

    // what a branch may order from an Express branch: everything, or for a guest only what the admin ticked
    async getOrderableProducts(branch: Branch, supplierId: Id): Promise<ExpressProduct[]> {
        const products = await this.getProducts(supplierId);
        if (!branch.guest) return products;
        const allowed = new Set((branch.guestProductIds ?? []).map(id => id.toString()));
        return products.filter(p => allowed.has(p._id.toString()));
    }

    // ---------------- products and prices ----------------

    async getProducts(expressBranchId: Id): Promise<ExpressProduct[]> {
        return ExpressProductModel.find({ expressBranchId }).sort({ name: 1 }).lean<ExpressProduct[]>();
    }

    async getProduct(id: string): Promise<ExpressProduct | null> {
        if (!Types.ObjectId.isValid(id)) return null;
        return ExpressProductModel.findById(id).lean<ExpressProduct>();
    }

    // null = a product with that name already exists in this Express branch
    async createProduct(expressBranchId: Id, name: string, price: number): Promise<ExpressProduct | null> {
        try {
            return (await ExpressProductModel.create({ expressBranchId, name, price })).toObject() as ExpressProduct;
        } catch (err: any) {
            if (err.code === 11000) return null;
            throw err;
        }
    }

    async updatePrice(id: string, price: number): Promise<ExpressProduct | null> {
        if (!Types.ObjectId.isValid(id)) return null;
        return ExpressProductModel.findByIdAndUpdate(id, { price }, { new: true }).lean<ExpressProduct>();
    }

    async deleteProduct(id: string): Promise<ExpressProduct | null> {
        if (!Types.ObjectId.isValid(id)) return null;
        return ExpressProductModel.findByIdAndDelete(id).lean<ExpressProduct>();
    }

    // ---------------- orders ----------------

    async createOrder(data: { orderBranchId: Id; supplierBranchId: Id; requestedBy: Id; neededDate: Date; items: ExpressOrderItem[] }): Promise<ExpressOrder> {
        return (await ExpressOrderModel.create(data)).toObject() as ExpressOrder;
    }

    async getOrder(id: string | Id): Promise<ExpressOrder | null> {
        if (typeof id === 'string' && !Types.ObjectId.isValid(id)) return null;
        return ExpressOrderModel.findById(id).lean<ExpressOrder>();
    }

    // new orders (and ones still waiting for someone to send them) of an Express branch
    async getPendingForSupplier(supplierBranchId: Id): Promise<ExpressOrder[]> {
        return ExpressOrderModel
            .find({ supplierBranchId, status: { $in: [ExpressOrderStatus.NEW, ExpressOrderStatus.ASSIGNED] } })
            .sort({ createdAt: 1 })
            .lean<ExpressOrder[]>();
    }

    async setGroupMessage(orderId: Id, chatId: number, messageId: number): Promise<void> {
        await ExpressOrderModel.updateOne({ _id: orderId }, { $set: { groupChatId: chatId, groupMessageId: messageId } });
    }

    // an Express manager tags who is responsible: once, so a second tap (or another manager) cannot assign again
    async assign(orderId: Id, memberId: Id): Promise<ExpressOrder | null> {
        return ExpressOrderModel.findOneAndUpdate(
            { _id: orderId, status: ExpressOrderStatus.NEW },
            { $set: { status: ExpressOrderStatus.ASSIGNED, assignedTo: memberId, assignedAt: nowInSeoul() }, $unset: { draft: '' } },
            { new: true }
        ).lean<ExpressOrder>();
    }

    // start editing quantities: sending (from what was ordered) or confirming (from what was sent)
    async startDraft(orderId: Id, status: ExpressOrderStatus, quantities: QtyItem[]): Promise<ExpressOrder | null> {
        return ExpressOrderModel.findOneAndUpdate(
            { _id: orderId, status },
            { $set: { draft: quantities } },
            { new: true }
        ).lean<ExpressOrder>();
    }

    // +1 / -1 on one product of the draft, kept between 0 and MAX_QTY
    async adjustDraft(orderId: Id, productId: Id, delta: 1 | -1): Promise<ExpressOrder | null> {
        const order = await ExpressOrderModel.findById(orderId).lean<ExpressOrder>();
        const current = order?.draft?.find(d => d.productId.equals(productId));
        if (!order || !current) return order;
        const qty = Math.min(MAX_QTY, Math.max(0, current.qty + delta));
        return ExpressOrderModel.findOneAndUpdate(
            { _id: orderId },
            { $set: { 'draft.$[d].qty': qty } },
            { new: true, arrayFilters: [{ 'd.productId': productId }] }
        ).lean<ExpressOrder>();
    }

    // not asked yet, and the day it was needed on is over: the ordering branch is asked the day after the ordered date,
    // whether or not the Express side marked it sent
    async getDueForConfirmation(): Promise<ExpressOrder[]> {
        const today = nowInSeoul();
        const startOfToday = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
        return ExpressOrderModel
            .find({
                status: { $in: [ExpressOrderStatus.NEW, ExpressOrderStatus.ASSIGNED, ExpressOrderStatus.SENT] },
                askedAt: { $exists: false },
                neededDate: { $lt: startOfToday },
            })
            .lean<ExpressOrder[]>();
    }

    // true only for the call that gets to ask, so the question goes out once
    async claimAsk(orderId: Id): Promise<boolean> {
        const res = await ExpressOrderModel.updateOne(
            { _id: orderId, askedAt: { $exists: false }, status: { $in: [ExpressOrderStatus.NEW, ExpressOrderStatus.ASSIGNED, ExpressOrderStatus.SENT] } },
            { $set: { askedAt: nowInSeoul() } },
        );
        return res.modifiedCount > 0;
    }

    // nobody marked it sent: it counts as sent in full, so the ordering branch can confirm what really arrived
    async sendAsOrdered(order: ExpressOrder): Promise<ExpressOrder | null> {
        return ExpressOrderModel.findOneAndUpdate(
            { _id: order._id, status: { $in: [ExpressOrderStatus.NEW, ExpressOrderStatus.ASSIGNED] } },
            { $set: { status: ExpressOrderStatus.SENT, sentItems: order.items.map(i => ({ productId: i.productId, qty: i.qty })), sentAt: nowInSeoul() }, $unset: { draft: '' } },
            { new: true },
        ).lean<ExpressOrder>();
    }

    // orders needed today (Seoul day) that are not confirmed yet: what drivers deliver and the Express branch sends
    async getNeededToday(): Promise<ExpressOrder[]> {
        const now = nowInSeoul();
        const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        const end = new Date(start.getTime() + 86_400_000);
        return ExpressOrderModel
            .find({ neededDate: { $gte: start, $lt: end }, status: { $in: [ExpressOrderStatus.NEW, ExpressOrderStatus.ASSIGNED, ExpressOrderStatus.SENT] } })
            .sort({ createdAt: 1 })
            .lean<ExpressOrder[]>();
    }

    // true only for the call that gets to send it, so the reminder goes out once per order
    async claimNotice(orderId: Id, field: 'driverNotifiedAt' | 'groupRemindedAt'): Promise<boolean> {
        const res = await ExpressOrderModel.updateOne({ _id: orderId, [field]: { $exists: false } }, { $set: { [field]: nowInSeoul() } });
        return res.modifiedCount > 0;
    }

    // nobody was reached: allow the next run to try again
    async releaseNotice(orderIds: Id[], field: 'driverNotifiedAt' | 'groupRemindedAt'): Promise<void> {
        await ExpressOrderModel.updateMany({ _id: { $in: orderIds } }, { $unset: { [field]: '' } });
    }

    // nobody could be asked (every message failed): let the next run try again
    async releaseAsk(orderId: Id): Promise<void> {
        await ExpressOrderModel.updateOne({ _id: orderId, status: ExpressOrderStatus.SENT }, { $unset: { askedAt: '' } });
    }

    // the ordering branch confirmed the quantities: the order is final and is charged to the branch
    async markReceived(orderId: Id, memberId: Id, quantities: QtyItem[]): Promise<ExpressOrder | null> {
        return ExpressOrderModel.findOneAndUpdate(
            { _id: orderId, status: ExpressOrderStatus.SENT },
            { $set: { status: ExpressOrderStatus.RECEIVED, receivedItems: quantities, receivedAt: nowInSeoul(), receivedBy: memberId }, $unset: { draft: '' } },
            { new: true }
        ).lean<ExpressOrder>();
    }

    // ---------------- receipts ----------------

    // the months (newest first) that have confirmed orders, optionally for one ordering branch
    async getReceivedMonths(supplierBranchId: Id, orderBranchId?: Id): Promise<{ year: number; month: number }[]> {
        const rows = await ExpressOrderModel.aggregate([
            { $match: { supplierBranchId, status: ExpressOrderStatus.RECEIVED, receivedAt: { $exists: true }, ...(orderBranchId ? { orderBranchId } : {}) } },
            { $group: { _id: { year: { $year: '$receivedAt' }, month: { $month: '$receivedAt' } } } },
            { $sort: { '_id.year': -1, '_id.month': -1 } },
        ]);
        return rows.map(r => ({ year: r._id.year, month: r._id.month }));
    }

    // every confirmed order a branch received in a month, from all its Express branches
    async getReceivedForBranchInMonth(orderBranchId: Id, year: number, month: number): Promise<ExpressOrder[]> {
        const { start, end } = monthRange(year, month);
        return ExpressOrderModel
            .find({ orderBranchId, status: ExpressOrderStatus.RECEIVED, receivedAt: { $gte: start, $lt: end } })
            .sort({ receivedAt: 1 })
            .lean<ExpressOrder[]>();
    }

    // the branches that received anything from Express in a month
    async getBranchIdsReceivedInMonth(year: number, month: number): Promise<Types.ObjectId[]> {
        const { start, end } = monthRange(year, month);
        return ExpressOrderModel.distinct('orderBranchId', { status: ExpressOrderStatus.RECEIVED, receivedAt: { $gte: start, $lt: end } });
    }

    // the main manager corrected the received quantities of a confirmed order of their branch
    async correctReceived(orderId: Id, orderBranchId: Id, quantities: QtyItem[], by: Id): Promise<boolean> {
        const res = await ExpressOrderModel.updateOne(
            { _id: orderId, orderBranchId, status: ExpressOrderStatus.RECEIVED },
            { $set: { receivedItems: quantities, correctedAt: nowInSeoul(), correctedBy: by } }
        );
        return res.matchedCount === 1;
    }

    // confirmed orders of one Express branch in a month, optionally for one ordering branch
    async getReceivedInMonth(supplierBranchId: Id, year: number, month: number, orderBranchId?: Id): Promise<ExpressOrder[]> {
        const { start, end } = monthRange(year, month);
        return ExpressOrderModel
            .find({
                supplierBranchId,
                status: ExpressOrderStatus.RECEIVED,
                receivedAt: { $gte: start, $lt: end },
                ...(orderBranchId ? { orderBranchId } : {}),
            })
            .sort({ receivedAt: 1 })
            .lean<ExpressOrder[]>();
    }
}

export { asId };
export default ExpressService;
