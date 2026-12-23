import mongoose, { Schema, SchemaType } from 'mongoose';
import {MemberType, MemberStatus, ManagerRole} from '../libs/enums/member.enum';

const memberSchema = new Schema({
    telegramId: { 
        type: Number, 
        required: true, 
        unique: true 
    },
    name: { 
        type: String, 
        required: true 
    },
    username: { 
        type: String, 
        unique: true,
        sparse: true
    },
    phone: { 
        type: String, 
        required: true 
    },
    language: {
        type: String,
        enum: ['uz', 'tr', 'en', 'ko'],
        default: 'uz'
    },
    type: { 
        type: String, 
        enum: MemberType, 
        default: MemberType.USER 
    },
    managerRole: {
        type: String,
        enum: ManagerRole   // only for type MANAGER; unset = MAIN
    },
    panel: {
        type: String,
        enum: ['EMPLOYEE', 'MANAGER', 'ADMIN', 'BOSS']   // the menu the member switched to; a manager defaults to EMPLOYEE, an admin to ADMIN
    },
    status: { 
        type: String, 
        enum: MemberStatus, 
        default: MemberStatus.ACTIVE 
    },
    branchId: {
        type: Schema.Types.ObjectId, //set by Boss/Admin
        ref: 'Branch'
    },
    hourlyRate: { 
        type: Number //set by manager
    }, 
    bankName: { 
        type: String //set by manager
    },  
    bankAccount: { 
        type: String //set by manager
    }, 
    kioskCode: {
        type: String,   // the 4 digits typed on the branch tablet to check in / out; unique across everyone
        unique: true,
        sparse: true
    },
    phoneCheckInUntil: {
        type: Date      // a manager let this person check in from the phone until then (Seoul time stored as UTC)
    },
},
    {timestamps: true}
);

export default mongoose.model('Member', memberSchema);

