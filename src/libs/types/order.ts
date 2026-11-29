import { Types } from "mongoose";
import { OrderStatus } from "../enums/order.enum";

export interface OrderItem {
    productId: Types.ObjectId;
    name: string;               // snapshot at order time
    qty?: number;               // how many; orders placed before quantities existed have none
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
    driverMessageId?: number;   // the message the driver got at 00:01
    orderedBy?: Types.ObjectId;
    receivedBy?: Types.ObjectId;
    groupMessageId?: number;    // the message currently shown in the group
    createdAt: Date;
    updatedAt: Date;
}