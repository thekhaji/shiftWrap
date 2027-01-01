import MemberModel from '../schema/Member.model';
import { Member, MemberInput, MemberManagerUpdate, MenuPanel } from '../libs/types/member';
import Errors, { HttpCode, Message } from '../libs/Errors';
import { Types } from 'mongoose';
import { Lang } from '../libs/i18n';
import { ManagerRole, MemberStatus, MemberType } from '../libs/enums/member.enum';

// a branch has one main manager and any number of assistants
export const MAX_MAIN_MANAGERS = 1;

// callback data carries the role as one letter
export type RoleCode = 'M' | 'A';
export function roleFromCode(code?: string): ManagerRole {
    return code === 'A' ? ManagerRole.ASSISTANT : ManagerRole.MAIN;
}

export function roleOf(member: Member): ManagerRole {
    return member.managerRole ?? ManagerRole.MAIN;
}

class MemberService {
    private readonly memberModel;

    constructor() {
        this.memberModel = MemberModel;
    }

    async getMemberById(memberId: Types.ObjectId): Promise<Member | null> {
        return this.memberModel.findById(memberId).lean<Member>();
    }

    async getMemberByTelegramId(telegramId: number): Promise<Member | null> {
        const member = await this.memberModel.findOne({ telegramId });
        return member ? (member.toObject() as Member) : null;
    }

    async createMember(memberInput: MemberInput): Promise<Member> {
        const exist = await this.getMemberByTelegramId(memberInput.telegramId);
        if (exist) {
            throw new Errors(HttpCode.BAD_REQUEST, Message.EXISTING_USER);
        }

        try {
            const newMember = await this.memberModel.create(memberInput);
            return newMember.toObject() as Member;
        } catch (error: any) {
            console.error("Error creating member:", error);
            if (error.code === 11000) {
                throw new Errors(HttpCode.BAD_REQUEST, Message.EXISTING_USER);
            }
            throw new Errors(HttpCode.BAD_REQUEST, Message.CREATE_FAILED);
        }
    }

    async getMembersByIds(memberIds: Types.ObjectId[]): Promise<Member[]> {
        const members = await this.memberModel.find({ _id: { $in: memberIds } });
        return members.map(member => member.toObject() as Member);
    }

    async getAllMembers(): Promise<Member[]> {
        const members = await this.memberModel.find();
        return members.map(member => member.toObject() as Member);
    }

    // the manager / admin switched between their menus
    async setPanel(telegramId: number, panel: MenuPanel): Promise<Member> {
        const member = await this.memberModel.findOneAndUpdate({ telegramId }, { panel }, { new: true });
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return member.toObject() as Member;
    }

    async setLanguage(telegramId: number, language: Lang): Promise<Member> {
        const member = await this.memberModel.findOneAndUpdate({ telegramId }, { language }, { new: true });
        if (!member) {
            throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        }
        return member.toObject() as Member;
    }

    // everyone who works at the branch (employees and managers), confirmed only
    async getActiveMembersByBranch(branchId: Types.ObjectId): Promise<Member[]> {
        return this.memberModel
            .find({ branchId, status: MemberStatus.ACTIVE, type: { $in: [MemberType.USER, MemberType.MANAGER] } })
            .sort({ name: 1 })
            .lean<Member[]>();
    }

    async getManagersByBranch(branchId: Types.ObjectId): Promise<Member[]> {
        return this.memberModel.find({ type: MemberType.MANAGER, branchId }).sort({ name: 1 }).lean<Member[]>();
    }

    // one main manager per branch, any number of assistants; re-assigning the same person is fine
    async assignManager(telegramId: number, branchId: Types.ObjectId, role: ManagerRole = ManagerRole.MAIN): Promise<Member> {
        const managers = await this.getManagersByBranch(branchId);
        const otherMains = managers.filter(m => roleOf(m) === ManagerRole.MAIN && m.telegramId !== telegramId);
        if (role === ManagerRole.MAIN && otherMains.length >= MAX_MAIN_MANAGERS) {
            throw new Errors(HttpCode.BAD_REQUEST, Message.MANAGER_LIMIT);
        }
        return this.updateMember(telegramId, { type: MemberType.MANAGER, managerRole: role, branchId, status: MemberStatus.ACTIVE });
    }

    // employee changed their mind or was rejected: they pick a branch again
    // An employee, assistant or manager leaves: no branch, no role, no tablet code, and no use of the bot until they
    // join again. Their shifts, reports and papers stay as history. null = not someone who can be removed (any more).
    async removeEmployee(memberId: Types.ObjectId): Promise<Member | null> {
        return this.memberModel.findOneAndUpdate(
            { _id: memberId, type: { $in: [MemberType.USER, MemberType.MANAGER] }, status: { $ne: MemberStatus.INACTIVE } },
            { $set: { type: MemberType.USER, status: MemberStatus.INACTIVE }, $unset: { branchId: '', managerRole: '', panel: '', kioskCode: '' } },
            { new: true }
        ).lean<Member>();
    }

    // someone who was removed presses /start: they choose a branch and wait to be confirmed, like anyone new
    async rejoin(telegramId: number): Promise<Member | null> {
        return this.memberModel.findOneAndUpdate(
            { telegramId, type: MemberType.USER, status: MemberStatus.INACTIVE },
            { $set: { status: MemberStatus.PENDING }, $unset: { branchId: '' } },
            { new: true }
        ).lean<Member>();
    }

    async clearBranch(telegramId: number): Promise<void> {
        await this.memberModel.updateOne({ telegramId }, { $unset: { branchId: '' } });
    }

    // the people an admin broadcast can reach: confirmed employees, and the managers and assistants of our own branches
    async getActiveEmployees(): Promise<Member[]> {
        return this.memberModel.find({ type: MemberType.USER, status: MemberStatus.ACTIVE, branchId: { $exists: true } }).sort({ name: 1 }).lean<Member[]>();
    }

    async getActiveManagers(): Promise<Member[]> {
        return this.memberModel.find({ type: MemberType.MANAGER, status: MemberStatus.ACTIVE, branchId: { $exists: true } }).sort({ name: 1 }).lean<Member[]>();
    }

    async getBossesAndAdmins(): Promise<Member[]> {
        return this.memberModel.find({ type: { $in: [MemberType.BOSS, MemberType.ADMIN] } }).lean<Member[]>();
    }

    // Atomic answer to a join request: only a still-pending employee who asked for THIS branch.
    // Confirm -> active; reject -> branch cleared so they pick again. null = already handled.
    async resolveJoinRequest(telegramId: number, branchId: Types.ObjectId, approve: boolean): Promise<Member | null> {
        return this.memberModel.findOneAndUpdate(
            { telegramId, type: MemberType.USER, status: MemberStatus.PENDING, branchId },
            approve ? { status: MemberStatus.ACTIVE } : { $unset: { branchId: '' } },
            { new: true }
        ).lean<Member>();
    }

    // accounts listed in ADMIN_TELEGRAM_IDS are always admins
    async ensureAdmins(telegramIds: number[]): Promise<void> {
        if (telegramIds.length === 0) return;
        await this.memberModel.updateMany(
            { telegramId: { $in: telegramIds }, type: { $ne: MemberType.ADMIN } },
            { type: MemberType.ADMIN, status: MemberStatus.ACTIVE, $unset: { branchId: '', managerRole: '' } }
        );
    }

    // employees waiting for their branch manager; no branch = every branch
    async getPendingMembers(branchId?: Types.ObjectId): Promise<Member[]> {
        return this.memberModel
            .find({ type: MemberType.USER, status: MemberStatus.PENDING, branchId: branchId ?? { $exists: true } })
            .sort({ createdAt: 1 })
            .lean<Member[]>();
    }

    // an invited boss: no branch, no confirmation needed
    async promoteToBoss(telegramId: number): Promise<Member> {
        const member = await this.memberModel.findOneAndUpdate(
            { telegramId },
            { type: MemberType.BOSS, status: MemberStatus.ACTIVE, $unset: { branchId: '', managerRole: '' } },
            { new: true }
        );
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return member.toObject() as Member;
    }

    // an Express driver: has no branch, receives the orders of every Express branch
    async makeDriver(telegramId: number): Promise<Member> {
        const member = await this.memberModel.findOneAndUpdate(
            { telegramId },
            { type: MemberType.DRIVER, status: MemberStatus.ACTIVE, $unset: { branchId: '', managerRole: '' } },
            { new: true }
        );
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return member.toObject() as Member;
    }

    // a vegetable driver: no branch of their own; the admin assigns branches to them
    async makeVegDriver(telegramId: number): Promise<Member> {
        const member = await this.memberModel.findOneAndUpdate(
            { telegramId },
            { type: MemberType.VEG_DRIVER, status: MemberStatus.ACTIVE, $unset: { branchId: '', managerRole: '', panel: '' } },
            { new: true }
        );
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return member.toObject() as Member;
    }

    // no longer a vegetable driver: back to a plain, inactive member with no branch
    async removeVegDriver(memberId: Types.ObjectId): Promise<Member | null> {
        return this.memberModel.findOneAndUpdate(
            { _id: memberId, type: MemberType.VEG_DRIVER },
            { type: MemberType.USER, status: MemberStatus.INACTIVE, $unset: { branchId: '', managerRole: '', panel: '' } },
            { new: true }
        ).lean<Member>();
    }

    async getVegDrivers(): Promise<Member[]> {
        return this.memberModel.find({ type: MemberType.VEG_DRIVER, status: MemberStatus.ACTIVE }).sort({ name: 1 }).lean<Member[]>();
    }

    async getDrivers(): Promise<Member[]> {
        return this.memberModel.find({ type: MemberType.DRIVER, status: MemberStatus.ACTIVE }).sort({ name: 1 }).lean<Member[]>();
    }

    // no longer a driver: back to a plain, inactive member with no branch
    async removeDriver(memberId: Types.ObjectId): Promise<Member | null> {
        return this.memberModel.findOneAndUpdate(
            { _id: memberId, type: MemberType.DRIVER },
            { type: MemberType.USER, status: MemberStatus.INACTIVE, $unset: { branchId: '', managerRole: '' } },
            { new: true }
        ).lean<Member>();
    }

    // back to a plain employee of the same branch: they stay on its employee list
    async removeManager(telegramId: number): Promise<Member> {
        const member = await this.memberModel.findOneAndUpdate(
            { telegramId },
            { type: MemberType.USER, status: MemberStatus.ACTIVE, $unset: { managerRole: '', panel: '' } },
            { new: true }
        );
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return member.toObject() as Member;
    }

    async updateMember(telegramId: number, updateData: MemberManagerUpdate): Promise<Member> {
        const member = await this.memberModel.findOneAndUpdate(
            { telegramId },
            updateData,
            { new: true }
        );
        if (!member) {
            throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        }
        return member.toObject() as Member;
    }
}

export default MemberService;