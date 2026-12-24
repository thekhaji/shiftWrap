import { Types } from "mongoose";
import { ExpressType } from "../enums/express.enum";

export interface Branch {
    _id: Types.ObjectId;
    name: string;
    lat?: number;                 // a guest restaurant has no location
    lng?: number;
    orderGroupId?: number;
    express?: ExpressType;                // this branch is Taksim Express or Troy Express
    expressGroupId?: number;              // Express branch only: the group that receives the orders
    expressSupplierIds?: Types.ObjectId[];   // the Express branches this branch may order products from (one or both)
    vegRemindedFor?: Date;        // the delivery morning the order reminder was already sent for
    vegetableDriverId?: Types.ObjectId;   // the vegetable driver (a member) who receives this branch's vegetable orders
    guest?: boolean;              // a restaurant that is not ours: it only orders from Express
    guestProductIds?: Types.ObjectId[];   // guest only: the Express products it may order
    guestRemoved?: boolean;       // guest only: the admin removed it (history stays)
    productIds?: Types.ObjectId[];  // products this branch storage may order, set by admin
    cleaningGroupId?: number;   // group that receives the weekly cleaning slides
    kioskToken?: string;        // the secret in the branch tablet's link; set = check in on the tablet, not the phone
    phoneCheckInUntil?: Date;   // a manager let everyone here use the phone until then (Seoul time stored as UTC)
    threadIds?:{
        "order": number;
        "ordered": number;
        "arrived": number;
    };
    createdAt: Date;
    updatedAt: Date;
}

export interface BranchInput {
    name: string;
    lat: number;
    lng: number;
}