import {ManagerRole, MemberType} from '../enums/member.enum';
import {Member} from '../types/member';

export function hasManagerPermission(member: Member): boolean 
{
    return member.type === MemberType.MANAGER && !!member.branchId;
}

export function isManagerOf(member: Member, branchId: string): boolean {
    return member.type === MemberType.MANAGER && member.branchId?.toString() === branchId;
}

export function isBossOrAdmin(member: Member): boolean {
    return member.type === MemberType.BOSS || member.type === MemberType.ADMIN;
}

// only admins manage the product catalog and branch storage access
export function isAdmin(member: Member): boolean {
    return member.type === MemberType.ADMIN;
}

// the branch assistant runs the branch day to day but never sees pay
export function isAssistant(member: Member): boolean {
    return member.type === MemberType.MANAGER && member.managerRole === ManagerRole.ASSISTANT;
}

// salary, bank details, payroll, branch report and approving report edits:
// bosses, admins and the main manager of a branch (not the assistant)
export function hasSalaryAccess(member: Member): boolean {
    return isBossOrAdmin(member) || (hasManagerPermission(member) && !isAssistant(member));
}

export function isSalaryManagerOf(member: Member, branchId: string): boolean {
    return isManagerOf(member, branchId) && !isAssistant(member);
}

// Removing someone from the bot: the admin (anyone who works at a branch, managers too) or the main manager of the
// branch (its employees and assistants). Never yourself, a boss or an admin.
export function canRemoveMember(actor: Member, target: Member): boolean {
    if (actor._id.toString() === target._id.toString()) return false;
    if (target.type !== MemberType.USER && target.type !== MemberType.MANAGER) return false;
    if (isAdmin(actor)) return true;
    if (!target.branchId || !isSalaryManagerOf(actor, target.branchId.toString())) return false;
    return target.type === MemberType.USER || isAssistant(target);
}
