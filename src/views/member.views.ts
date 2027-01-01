import { Keyboard, InlineKeyboard } from "grammy";
import { Member } from "../libs/types/member";
import { Branch } from "../libs/types/branch";
import { Lang, t } from "../libs/i18n";


export function askPhoneView(lang: Lang) {
    return {
        text: t(lang, 'reg.askPhone'),
        keyboard: new Keyboard()
            .requestContact(t(lang, 'reg.sendPhone'))
            .resized()
            .oneTime(),
    };
}

// admin: which branch's employees to look at
export function employeeBranchPickerView(lang: Lang, branches: Branch[]) {
    const keyboard = new InlineKeyboard();
    for (const branch of branches) keyboard.text(branch.name, `emp_branch:${branch._id.toString()}`).row();
    return { text: t(lang, 'emp.pickBranch'), keyboard };
}

// admin: choose the branch an employee moves to
export function branchMovePickerView(lang: Lang, user: Member, branches: Branch[], currentBranch: string) {
    const keyboard = new InlineKeyboard();
    for (const branch of branches) keyboard.text(branch.name, `emp_mvb:${user.telegramId},${branch._id.toString()}`).row();
    return { text: t(lang, 'emp.pickNewBranch', { name: user.name, branch: currentBranch }), keyboard };
}

export function userPickerView(lang: Lang, users: Member[]) {
    const keyboard = new InlineKeyboard();
    const sortedUsers = users.sort((a, b) => a.name.localeCompare(b.name));
    for (const user of sortedUsers) {
        keyboard.text(user.name, `user_picker:${user.telegramId.toString()}`).row();
    }
    return {
        text: t(lang, 'emp.pick'),
        keyboard,
    };
}

// salary = false (the branch assistant): only name and phone can be changed and pay details stay hidden
export function userEditView(lang: Lang, user: Member, branchName: string | null, salary = true, canMoveBranch = false, canRemove = false) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'emp.btnName'), `edit_user:${user.telegramId},name`).row()
        .text(t(lang, 'emp.btnPhone'), `edit_user:${user.telegramId},phone`).row();
    if (salary) {
        keyboard
            .text(t(lang, 'emp.btnBankName'), `edit_user:${user.telegramId},bankName`).row()
            .text(t(lang, 'emp.btnBankAccount'), `edit_user:${user.telegramId},bankAccount`).row()
            .text(t(lang, 'emp.btnRate'), `edit_user:${user.telegramId},hourlyRate`).row();
    }

    if (canMoveBranch) keyboard.text(t(lang, 'emp.btnBranch'), `emp_mv:${user.telegramId}`).row();
    if (canRemove) keyboard.text(t(lang, 'emp.btnRemove'), `emp_rm:${user.telegramId}`).row();

    const unknown = t(lang, 'common.unknown');
    if (!salary) {
        return { text: t(lang, 'emp.cardLimited', { name: user.name, phone: user.phone, branch: branchName || unknown }), keyboard };
    }
    return {
        text: t(lang, 'emp.card', {
            name: user.name,
            phone: user.phone,
            branch: branchName || unknown,
            bank: user.bankName || unknown,
            account: user.bankAccount || unknown,
            rate: user.hourlyRate !== undefined ? t(lang, 'emp.rate', { n: user.hourlyRate }) : unknown,
        }),
        keyboard,
    };
}

export function askEditFieldDetailView(lang: Lang, userName: string, field: string) {
    const keys = {
        name: 'emp.ask.name',
        phone: 'emp.ask.phone',
        bankName: 'emp.ask.bankName',
        bankAccount: 'emp.ask.bankAccount',
        hourlyRate: 'emp.ask.hourlyRate',
    } as const;
    const key = keys[field as keyof typeof keys];
    return {
        text: key ? t(lang, key, { name: userName }) : "",
        keyboard: new Keyboard()
            .text(t(lang, 'menu.home'))
            .resized()
            .oneTime(),
    };
}

export function branchChoiceView(lang: Lang, branches: { _id: { toString(): string }; name: string }[]) {
    const keyboard = new InlineKeyboard();
    for (const branch of branches) keyboard.text(branch.name, `reg_branch:${branch._id.toString()}`).row();
    return { text: t(lang, 'reg.askBranch'), keyboard };
}

// shown to an employee while the branch manager has not answered yet
export function pendingView(lang: Lang, branchName: string) {
    const keyboard = new InlineKeyboard().text(t(lang, 'reg.changeBranch'), 'reg_change');
    return { text: t(lang, 'reg.pending', { branch: branchName }), keyboard };
}

// sent to the branch manager(s)
export function joinRequestView(lang: Lang, member: Member, branchName: string, branchId: string) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'reg.btnConfirm'), `reg_ok:${member.telegramId}:${branchId}`)
        .text(t(lang, 'reg.btnReject'), `reg_no:${member.telegramId}:${branchId}`);
    return { text: t(lang, 'reg.approveAsk', { name: member.name, phone: member.phone, branch: branchName }), keyboard };
}

// "Are you sure?" before someone is removed
export function removeConfirmView(lang: Lang, user: Member, checkedIn: boolean) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'emp.btnRemoveYes'), `emp_rmy:${user.telegramId}`).row()
        .text(t(lang, 'common.cancel'), `emp_rmn:${user.telegramId}`);
    const text = t(lang, 'emp.removeAsk', { name: user.name }) + (checkedIn ? `\n\n${t(lang, 'emp.removeCheckedIn')}` : '');
    return { text, keyboard };
}
