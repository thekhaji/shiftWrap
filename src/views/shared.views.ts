import { Keyboard, InlineKeyboard } from "grammy";
import { Member } from "../libs/types/member";
import { hasManagerPermission, hasSalaryAccess } from "../libs/utils/permission";
import { branchHasExpress, branchIsGuest } from "../libs/utils/expressAccess";
import { DEFAULT_LANG, LANGUAGES, LANGUAGE_NAMES, Lang, t } from "../libs/i18n";
import AdvanceService from "../models/Advance.service";

const advanceService = new AdvanceService();

// "💵 Advances" is shown only to the employee and the boss of an advance that is still owed
const hasOpenAdvance = (member: Member) => advanceService.hasActive(member._id);

// a manager looks at the employee menu until they open the manager panel; an admin at the admin panel until they open the boss one
const managerPanelOf = (member: Member) => (member.panel === 'MANAGER' ? 'MANAGER' : 'EMPLOYEE');
const adminPanelOf = (member: Member) => (member.panel === 'BOSS' ? 'BOSS' : 'ADMIN');

// what a boss does (an admin sees the same in the boss panel)
function bossFeatures(keyboard: Keyboard, lang: Lang, assignManager: boolean, advances: boolean) {
    keyboard.text(t(lang, 'menu.addBranch')).row();
    keyboard.text(t(lang, 'menu.branchReport')).row();
    keyboard.text(t(lang, 'menu.payroll')).text(t(lang, 'menu.payrollStatus')).row();
    keyboard.text(t(lang, 'menu.expressReport')).row();
    keyboard.text(t(lang, 'menu.requests')).row();
    keyboard.text(t(lang, 'menu.docs')).row();
    if (advances) keyboard.text(t(lang, 'menu.advances')).row();
    if (assignManager) keyboard.text(t(lang, 'menu.assignManager')).row();
}

async function mainMenuKeyboard(member?: Member) {
    const lang = member?.language ?? DEFAULT_LANG;

    if (member?.type === "BOSS") {
        const keyboard = new Keyboard();
        bossFeatures(keyboard, lang, true, await hasOpenAdvance(member));
        return keyboard.text(t(lang, 'menu.language')).resized().persistent();
    }

    if (member?.type === "ADMIN") {
        const keyboard = new Keyboard();
        if (adminPanelOf(member) === 'BOSS') {
            bossFeatures(keyboard, lang, false, await hasOpenAdvance(member));
            keyboard.text(t(lang, 'menu.language')).row();
            return keyboard.text(t(lang, 'menu.adminPanel')).resized().persistent();
        }
        keyboard.text(t(lang, 'menu.employees')).row();
        keyboard.text(t(lang, 'menu.docs')).row();
        keyboard.text(t(lang, 'menu.inviteBoss')).row();
        keyboard.text(t(lang, 'menu.storage')).row();
        keyboard.text(t(lang, 'menu.branchSettings')).row();
        keyboard.text(t(lang, 'menu.expressSettings')).row();
        keyboard.text(t(lang, 'menu.cleaningStatus')).row();
        keyboard.text(t(lang, 'menu.broadcast')).row();
        if (await hasOpenAdvance(member)) keyboard.text(t(lang, 'menu.advances')).row();
        keyboard.text(t(lang, 'menu.language')).row();
        return keyboard.text(t(lang, 'menu.bossPanel')).resized().persistent();
    }

    // a driver only receives orders: their own papers and the language
    if (member?.type === "DRIVER" || member?.type === "VEG_DRIVER") {
        return new Keyboard().text(t(lang, 'menu.myDocs')).row().text(t(lang, 'menu.language')).resized().persistent();
    }

    // the owner of a guest restaurant: Express order (while it has access) and the language, nothing else
    if (member && hasManagerPermission(member) && await branchIsGuest(member.branchId)) {
        const keyboard = new Keyboard();
        // the owner orders, and checks and submits the month's Express deliveries like a branch's main manager
        if (await branchHasExpress(member.branchId)) keyboard.text(t(lang, 'menu.expressOrder')).row().text(t(lang, 'menu.expressSubmit')).row();
        return keyboard.text(t(lang, 'menu.language')).resized().persistent();
    }

    // a manager or assistant: the manager panel holds the management features
    if (member && hasManagerPermission(member) && managerPanelOf(member) === 'MANAGER') {
        const keyboard = new Keyboard();
        keyboard.text(t(lang, 'menu.storage')).row();
        // only managers of a branch the admin gave Express access to
        if (await branchHasExpress(member.branchId)) {
            keyboard.text(t(lang, 'menu.expressOrder')).row();
            // the main manager checks and submits the month's Express deliveries
            if (hasSalaryAccess(member)) keyboard.text(t(lang, 'menu.expressSubmit')).row();
        }
        keyboard.text(t(lang, 'menu.cleaningControl')).row();
        // a manager works shifts too: their own checklist and tasks, next to the branch's
        keyboard.text(t(lang, 'menu.tasks')).text(t(lang, 'menu.taskManage')).row();
        keyboard.text(t(lang, 'menu.kiosk')).row();   // the branch tablet: link, phone exceptions, codes, photos
        // the assistant never sees pay: no branch report, payroll or payroll status
        if (hasSalaryAccess(member)) {
            keyboard.text(t(lang, 'menu.branchReport')).row();
            keyboard.text(t(lang, 'menu.payroll')).text(t(lang, 'menu.payrollStatus')).row();
            keyboard.text(t(lang, 'menu.requestAdvance')).row();
            keyboard.text(t(lang, 'menu.docs')).row();   // the papers of the branch's people
        }
        keyboard.text(t(lang, 'menu.requests')).row();
        if (await hasOpenAdvance(member)) keyboard.text(t(lang, 'menu.advances')).row();
        keyboard.text(t(lang, 'menu.employees')).row();
        keyboard.text(t(lang, 'menu.language')).row();
        return keyboard.text(t(lang, 'menu.employeePanel')).resized().persistent();
    }

    const employeeKeyboard = new Keyboard()
        .text(t(lang, 'menu.checkIn'))
        .text(t(lang, 'menu.checkOut'))
        .row()
        .text(t(lang, 'menu.report'))
        .text(t(lang, 'menu.submitReport'))
        .row()
        .text(t(lang, 'menu.cleaning'))
        .text(t(lang, 'menu.tasks'))
        .row()
        .text(t(lang, 'menu.history'))
        .text(t(lang, 'menu.myDocs'))
        .row();
    if (member && await hasOpenAdvance(member)) employeeKeyboard.text(t(lang, 'menu.advances')).row();
    employeeKeyboard.text(t(lang, 'menu.language'));
    if (member && hasManagerPermission(member)) employeeKeyboard.row().text(t(lang, 'menu.managerPanel'));
    return employeeKeyboard.resized().persistent();
}

export async function mainMenuView(member: Member) {
    return {
        text: t(member.language ?? DEFAULT_LANG, 'common.welcome', { name: member.name }),
        keyboard: await mainMenuKeyboard(member),
    };
}

export async function backToMenuView(member?: Member) {
    return {
        text: t(member?.language ?? DEFAULT_LANG, 'common.home'),
        keyboard: await mainMenuKeyboard(member),
    };
}

export async function menuUpdatedView(member: Member) {
    return {
        text: t(member.language ?? DEFAULT_LANG, 'common.menuUpdated'),
        keyboard: await mainMenuKeyboard(member),
    };
}

export function errorView(lang: Lang) {
    return { text: t(lang, 'common.error') };
}

// language names are shown in their own language, so the same picker works for everyone
export function languagePickerView(callbackPrefix: string) {
    const keyboard = new InlineKeyboard();
    for (const lang of LANGUAGES) {
        keyboard.text(LANGUAGE_NAMES[lang], `${callbackPrefix}:${lang}`).row();
    }
    return { text: t('uz', 'lang.choose'), keyboard };
}
