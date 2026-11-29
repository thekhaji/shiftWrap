import { Types } from "mongoose";
import { OrderStatus } from "../enums/order.enum";

export interface OrderItem {
    productId: Types.ObjectId;
    name: string;               // snapshot at order time
    qty?: number;               // how many; orders placed before quantities existed have none
}

// vegetables added to today's order after it was sent to the driver
export interface VegetableAddition {
    _id: Types.ObjectId;
    at: Date;
    byName: string;
    items: OrderItem[];
}

export interface Order {
    _id: Types.ObjectId;
    branchId: Types.ObjectId;
    requestedBy: Types.ObjectId;
    status: OrderStatus;
    items: OrderItem[];
    vegetable?: boolean;        // a vegetable order: sent to the branch's vegetable driver, not to the group
    deliveryDate?: Date;        // vegetable orders: the morning it is delivered (Seoul day, midnight UTC)
    driverId?: Types.ObjectId;  // the vegetable driver it was sent to
    driverMessageId?: number;   // the message in the driver's chat, edited when more is added
    additions?: VegetableAddition[];
    orderedBy?: Types.ObjectId;
    receivedBy?: Types.ObjectId;
    groupMessageId?: number;    // the message currently shown in the group
    createdAt: Date;
    updatedAt: Date;
}