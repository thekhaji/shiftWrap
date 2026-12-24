import { InlineKeyboard } from 'grammy';
import { Types } from 'mongoose';
import { Lang, t } from '../libs/i18n';
import { Branch } from '../libs/types/branch';
import { Member } from '../libs/types/member';
import { Attendance } from '../libs/types/attendance';

const pad = (n: number) => String(n).padStart(2, '0');
export const kioskDate = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const kioskClock = (d: Date) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;

export function kioskBranchPickerView(lang: Lang, branches: Branch[]) {
    const keyboard = new InlineKeyboard();
    for (const b of branches) keyboard.text(`${b.kioskToken ? '🖥 ' : ''}${b.name}`, `ki_b:${b._id}`).row();
    return { text: t(lang, 'ki.pickBranch'), keyboard };
}

// the branch's tablet: set it up / get its link (main manager, boss, admin), and the day-to-day tools
export function kioskHomeView(lang: Lang, branch: Branch, canLink: boolean, phoneOpen: boolean, backToSettings = false) {
    const id = branch._id.toString();
    const keyboard = new InlineKeyboard();
    if (canLink) {
        if (branch.kioskToken) keyboard.text(t(lang, 'ki.btnLink'), `ki_l:${id}`).text(t(lang, 'ki.btnNewLink'), `ki_n:${id}`).row();
        else keyboard.text(t(lang, 'ki.btnSetup'), `ki_s:${id}`).row();
    }
    if (branch.kioskToken) {
        // the phone for everyone at this branch, for today (the tablet is broken, the Wi-Fi is down)
        keyboard.text(t(lang, phoneOpen ? 'ki.btnPhoneOff' : 'ki.btnPhone'), `${phoneOpen ? 'ki_po' : 'ki_ph'}:${id}`).row();
        keyboard.text(t(lang, 'ki.btnCode'), `ki_rc:${id}`).row();
    }
    keyboard.text(t(lang, 'ki.btnPhotos'), `ki_f:${id}`).row();
    if (backToSettings) keyboard.text(t(lang, 'bs.backShort'), `bs_b:${id}`);   // the admin came from Branch settings
    const status = t(lang, branch.kioskToken ? 'ki.statusOn' : 'ki.statusOff') + (branch.kioskToken && phoneOpen ? `\n\n${t(lang, 'ki.phoneOn')}` : '');
    return { text: t(lang, 'ki.home', { branch: branch.name, status }), keyboard };
}

export function kioskConfirmView(lang: Lang, branch: Branch, kind: 'setup' | 'new') {
    const id = branch._id.toString();
    const keyboard = new InlineKeyboard()
        .text(t(lang, kind === 'setup' ? 'ki.btnSetupYes' : 'ki.btnNewYes'), `${kind === 'setup' ? 'ki_sy' : 'ki_ny'}:${id}`)
        .row()
        .text(t(lang, 'common.cancel'), 'ki_x');
    return { text: t(lang, kind === 'setup' ? 'ki.confirmSetup' : 'ki.confirmNew', { branch: branch.name }), keyboard };
}

// the people of the branch, to give a new code or see photos
export function kioskMemberPickerView(lang: Lang, members: Member[], purpose: 'code' | 'photos') {
    const prefix = { code: 'ki_ra', photos: 'ki_fm' }[purpose];
    const keyboard = new InlineKeyboard();
    for (const m of members) keyboard.text(m.name, `${prefix}:${m._id}`).row();
    keyboard.text(t(lang, 'common.cancel'), 'ki_x');
    const title = { code: 'ki.pickCode', photos: 'ki.pickPhotos' } as const;
    return { text: t(lang, members.length ? title[purpose] : 'ki.nobody'), keyboard };
}

// the person's latest shifts with a photo: tap one to see its photos
export function kioskShiftPickerView(lang: Lang, name: string, shifts: (Attendance & { _id: Types.ObjectId })[]) {
    const keyboard = new InlineKeyboard();
    for (const s of shifts) {
        const from = new Date(s.checkIn);
        const to = s.checkOut ? kioskClock(new Date(s.checkOut)) : '…';
        keyboard.text(`${s.checkInPhoto ? '📸' : '▫️'}${s.checkOutPhoto ? '📸' : '▫️'} ${kioskDate(from)}  ${kioskClock(from)}–${to}`, `ki_fs:${s._id}`).row();
    }
    keyboard.text(t(lang, 'common.cancel'), 'ki_x');
    return { text: t(lang, shifts.length ? 'ki.pickShift' : 'ki.noPhotos', { name }), keyboard };
}
