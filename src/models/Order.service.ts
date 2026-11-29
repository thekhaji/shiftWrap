import { Types } from 'mongoose';
import OrderModel from '../schema/Order.model';
import { Order, OrderItem, VegetableAddition } from '../libs/types/order';
import { Product } from '../libs/types/product';
import { OrderStatus } from '../libs/enums/order.enum';
import Errors, { HttpCode, Message } from '../libs/Errors';
import { vegetableDeliveryDate } from '../libs/utils/time';

export const MAX_ORDER_QTY = 9999;

class OrderService {
    private readonly orderModel = OrderModel;

    async getOrCreateDraft(memberId: Types.ObjectId, branchId: Types.ObjectId): Promise<Order> {
        const filter = { requestedBy: memberId, branchId, status: OrderStatus.DRAFT };
        const existing = await this.orderModel.findOne(filter).lean<Order>();
        if (existing) return existing;
        try {
            const draft = await this.orderModel.create({ requestedBy: memberId, branchId });
            return draft.toObject() as Order;
        } catch (err: any) {
            // double tap: the partial index blocked a second draft, so read the first one
            if (err.code === 11000) return (await this.orderModel.findOne(filter).lean<Order>())!;
            throw err;
        }
    }

    // tap once = add, tap again = remove
    async toggleItem(draftId: Types.ObjectId, product: Product): Promise<Order> {
        const removed = await this.orderModel.findOneAndUpdate(
            { _id: draftId, status: OrderStatus.DRAFT, 'items.productId': product._id },
            { $pull: { items: { productId: product._id } } },
            { new: true }
        ).lean<Order>();
        if (removed) return removed;

        const added = await this.orderModel.findOneAndUpdate(
            { _id: draftId, status: OrderStatus.DRAFT },
            { $push: { items: { productId: product._id, name: product.name, qty: 1 } } },
            { new: true }
        ).lean<Order>();
        if (!added) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return added;
    }

    // set how many of one product the draft asks for (1 to MAX_ORDER_QTY); null = the product is not in the draft
    async setQty(draftId: Types.ObjectId, productId: Types.ObjectId, qty: number): Promise<Order | null> {
        const value = Math.min(MAX_ORDER_QTY, Math.max(1, Math.round(qty)));
        return this.orderModel.findOneAndUpdate(
            { _id: draftId, status: OrderStatus.DRAFT, 'items.productId': productId },
            { $set: { 'items.$.qty': value } },
            { new: true }
        ).lean<Order>();
    }

    // +1 / -1 on one product
    async adjustQty(draftId: Types.ObjectId, productId: Types.ObjectId, delta: 1 | -1): Promise<Order | null> {
        const draft = await this.orderModel.findOne({ _id: draftId, status: OrderStatus.DRAFT }).lean<Order>();
        const item = draft?.items.find(i => i.productId.equals(productId));
        if (!draft || !item) return null;
        return this.setQty(draftId, productId, (item.qty ?? 1) + delta);
    }

    // DRAFT -> one ORDER per product, so the boss can mark each product separately.
    // The basket is consumed; returns nothing if it was empty or already submitted.
    // `vegetableIds`: the products that go to the vegetable driver; together they become ONE order (vegetable: true).
    // `appendVegetables`: today's vegetable order already exists, so they are returned (not stored) to be added to it.
    async submitDraft(draftId: Types.ObjectId, vegetableIds: Set<string> = new Set(), appendVegetables = false): Promise<{ orders: Order[]; vegItems: OrderItem[] }> {
        const draft = await this.orderModel.findOneAndDelete({
            _id: draftId,
            status: OrderStatus.DRAFT,
            'items.0': { $exists: true },
        }).lean<Order>();
        if (!draft) return { orders: [], vegItems: [] };

        const veg = draft.items.filter(i => vegetableIds.has(i.productId.toString()));
        const rest = draft.items.filter(i => !vegetableIds.has(i.productId.toString()));
        const docs = await this.orderModel.insertMany([
            ...rest.map(item => ({ branchId: draft.branchId, requestedBy: draft.requestedBy, status: OrderStatus.ORDER, items: [item] })),
            ...(veg.length && !appendVegetables ? [{ branchId: draft.branchId, requestedBy: draft.requestedBy, status: OrderStatus.ORDER, vegetable: true, deliveryDate: vegetableDeliveryDate(), items: veg }] : []),
        ]);
        return { orders: docs.map(d => d.toObject() as Order), vegItems: appendVegetables ? veg : [] };
    }

    // the vegetable order of a branch for one morning that already reached its driver
    async getVegetableOrder(branchId: Types.ObjectId, deliveryDate: Date): Promise<Order | null> {
        return this.orderModel
            .findOne({ branchId, vegetable: true, status: OrderStatus.ORDERED, deliveryDate })
            .sort({ createdAt: -1 })
            .lean<Order>();
    }

    async addVegetableAddition(orderId: Types.ObjectId, addition: VegetableAddition): Promise<Order | null> {
        return this.orderModel.findOneAndUpdate({ _id: orderId, vegetable: true }, { $push: { additions: addition } }, { new: true }).lean<Order>();
    }

    async removeVegetableAddition(orderId: Types.ObjectId, additionId: Types.ObjectId): Promise<void> {
        await this.orderModel.updateOne({ _id: orderId }, { $pull: { additions: { _id: additionId } } });
    }

    // sending failed: put these products back in the basket
    async restoreItems(memberId: Types.ObjectId, branchId: Types.ObjectId, items: OrderItem[]): Promise<void> {
        if (items.length === 0) return;
        const draft = await this.getOrCreateDraft(memberId, branchId);
        await this.orderModel.updateOne({ _id: draft._id }, { $push: { items: { $each: items } } });
    }

    // posting to the group failed: drop these orders and put their products back in the basket
    async restoreToDraft(failed: Order[]): Promise<void> {
        if (failed.length === 0) return;
        const { requestedBy, branchId } = failed[0];
        await this.orderModel.deleteMany({
            _id: { $in: failed.map(o => o._id) },
            status: OrderStatus.ORDER,
        });
        const draft = await this.getOrCreateDraft(requestedBy, branchId);
        await this.orderModel.updateOne(
            { _id: draft._id },
            { $push: { items: { $each: failed.flatMap(o => o.items) } } }
        );
    }

    // delete a draft without creating one first
    async cancelDraftFor(memberId: Types.ObjectId, branchId: Types.ObjectId): Promise<void> {
        await this.orderModel.deleteOne({
            requestedBy: memberId,
            branchId,
            status: OrderStatus.DRAFT,
        });
    }

    // atomic moves: a double tap returns null the second time
    async markOrdered(orderId: Types.ObjectId, memberId: Types.ObjectId): Promise<Order | null> {
        return this.orderModel.findOneAndUpdate(
            { _id: orderId, status: OrderStatus.ORDER },
            { status: OrderStatus.ORDERED, orderedBy: memberId },
            { new: true }
        ).lean<Order>();
    }

    // a vegetable order reached the driver: it is done, there is no group message to follow
    async markVegetableSent(orderId: Types.ObjectId, driverId: Types.ObjectId, driverMessageId: number): Promise<void> {
        await this.orderModel.updateOne({ _id: orderId, status: OrderStatus.ORDER }, { status: OrderStatus.ORDERED, driverId, driverMessageId });
    }

    // cancel a new order (before anyone marked it ordered); null = it already moved on or was cancelled
    async cancelNewOrder(orderId: Types.ObjectId): Promise<Order | null> {
        return this.orderModel.findOneAndDelete({ _id: orderId, status: OrderStatus.ORDER }).lean<Order>();
    }

    async markArrived(orderId: Types.ObjectId, memberId: Types.ObjectId): Promise<Order | null> {
        return this.orderModel.findOneAndUpdate(
            { _id: orderId, status: OrderStatus.ORDERED },
            { status: OrderStatus.ARRIVED, receivedBy: memberId },
            { new: true }
        ).lean<Order>();
    }

    async setGroupMessageId(orderId: Types.ObjectId, messageId: number): Promise<void> {
        await this.orderModel.updateOne({ _id: orderId }, { groupMessageId: messageId });
    }

    async getById(orderId: string): Promise<Order | null> {
        if (!Types.ObjectId.isValid(orderId)) return null;
        return this.orderModel.findById(orderId).lean<Order>();
    }
}

export default OrderService;