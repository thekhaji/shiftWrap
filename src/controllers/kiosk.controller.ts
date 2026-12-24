import { Api, Bot, InputFile } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import KioskService, { phoneOpenToday } from '../models/Kiosk.service';
import { nowInSeoul } from '../libs/utils/time';
import MemberService from '../models/Member.service';
import BranchService from '../models/Branch.service';
import AttendanceService from '../models/Attendance.service';
import { Member } from '../libs/types/member';
import { Branch } from '../libs/types/branch';
import { MemberStatus } from '../libs/enums/member.enum';
import { hasManagerPermission, isAdmin, isAssistant, isBossOrAdmin } from '../libs/utils/permission';
import { kioskUrl } from '../libs/utils/config';
import { allLabels, DEFAULT_LANG, Lang, t } from '../libs/i18n';
import {
    kioskBranchPickerView, kioskClock, kioskConfirmView, kioskDate, kioskHomeView, kioskMemberPickerView, kioskShiftPickerView,
} from '../views/kiosk.views';

const kioskService = new KioskService();
const memberService = new MemberService();
const branchService = new BranchService();
const attendanceService = new AttendanceService();

const MAX_SHIFTS_LISTED = 15;
const langOf = (m: Member): Lang => m.language ?? DEFAULT_LANG;
const oid = (text: string) => (Types.ObjectId.isValid(text) ? new Types.ObjectId(text) : null);

// The branch tablet, seen from the bot: managers and assistants of a branch use it for their branch,
// bosses and admins for any branch. Setting it up and its link: the main manager, bosses and admins.

async function actorOf(ctx: MyContext): Promise<Member | null> {
    const m = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id) : null;
    return m && m.status === MemberStatus.ACTIVE ? m : null;
}

// one of our branches (not a guest restaurant), if this person may look after its tablet
async function branchFor(actor: Member, branchId: Types.ObjectId | null): Promise<Branch | null> {
    if (!branchId) return null;
    if (!isBossOrAdmin(actor) && !(hasManagerPermission(actor) && actor.branchId?.equals(branchId))) return null;
    const branch = await branchService.getBranchById(branchId);
    return branch && !branch.guest ? branch : null;
}

const canLink = (actor: Member) => isBossOrAdmin(actor) || (hasManagerPermission(actor) && !isAssistant(actor));

export function tabletLink(token: string): string | null {
    const base = kioskUrl();
    return base ? `${base}/k/${token}` : null;
}

async function notify(api: Api, member: Member, text: string) {
    await api.sendMessage(member.telegramId, text)
        .catch((err) => console.error(`tablet notice to ${member.telegramId} failed: ${err.description ?? err.message}`));
}

export function kioskController(bot: Bot<MyContext>) {

    async function home(ctx: MyContext, actor: Member, branch: Branch) {
        const view = kioskHomeView(ctx.lang, branch, canLink(actor), phoneOpenToday(branch, nowInSeoul()));
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    }

    // opened from a list of branches: the boss's picker, or the admin's Branch settings (which it replaces, with a way back)
    async function homeInPlace(ctx: MyContext, actor: Member, branch: Branch) {
        const view = kioskHomeView(ctx.lang, branch, canLink(actor), phoneOpenToday(branch, nowInSeoul()), isAdmin(actor));
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => ctx.reply(view.text, { reply_markup: view.keyboard }));
    }

    // the branch named in the button, or nothing (and the tap is answered) when this person may not use it
    async function branchOfTap(ctx: MyContext): Promise<{ actor: Member; branch: Branch } | null> {
        const actor = await actorOf(ctx);
        const branch = actor ? await branchFor(actor, oid(ctx.callbackQuery!.data!.split(':')[1])) : null;
        if (!actor || !branch) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermission'), show_alert: true });
            return null;
        }
        return { actor, branch };
    }

    // a person named in the button, who belongs to a branch this person looks after
    async function memberOfTap(ctx: MyContext): Promise<{ actor: Member; member: Member; branch: Branch } | null> {
        const actor = await actorOf(ctx);
        const id = oid(ctx.callbackQuery!.data!.split(':')[1]);
        const member = actor && id ? await memberService.getMemberById(id) : null;
        const branch = actor && member?.branchId ? await branchFor(actor, member.branchId) : null;
        if (!actor || !member || !branch || member.status !== MemberStatus.ACTIVE) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermission'), show_alert: true });
            return null;
        }
        return { actor, member, branch };
    }

    async function sendLink(ctx: MyContext, branch: Branch, token: string) {
        const url = tabletLink(token);
        // the link is a secret: shown without a preview card
        await ctx.reply(url ? t(ctx.lang, 'ki.link', { branch: branch.name, url }) : t(ctx.lang, 'ki.noUrl'), { link_preview_options: { is_disabled: true } });
    }

    bot.hears(allLabels('menu.kiosk'), async (ctx) => {
        const actor = await actorOf(ctx);
        if (actor && isBossOrAdmin(actor)) {
            const view = kioskBranchPickerView(ctx.lang, await branchService.getAllBranches());
            await ctx.reply(view.text, { reply_markup: view.keyboard });
            return;
        }
        const branch = actor ? await branchFor(actor, actor.branchId ?? null) : null;
        if (!actor || !branch) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        await home(ctx, actor, branch);
    });

    bot.callbackQuery(/^ki_b:/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        await ctx.answerCallbackQuery();
        await homeInPlace(ctx, found.actor, found.branch);
    });

    bot.callbackQuery('ki_x', async (ctx) => {
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.cancelled') });
        await ctx.editMessageReplyMarkup().catch(() => {});
    });

    // ---- setting up the tablet and its link ----

    bot.callbackQuery(/^ki_[sn]:/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        if (!canLink(found.actor)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermission'), show_alert: true });
        await ctx.answerCallbackQuery();
        const view = kioskConfirmView(ctx.lang, found.branch, ctx.callbackQuery.data.startsWith('ki_s:') ? 'setup' : 'new');
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    // set up: the branch gets its link, and everyone working there gets their code
    bot.callbackQuery(/^ki_sy:/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        if (!canLink(found.actor)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermission'), show_alert: true });
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        const { branch } = found;
        if (branch.kioskToken) {   // set up already (a second tap): just the link again
            await sendLink(ctx, branch, branch.kioskToken);
            return;
        }
        const token = await kioskService.newToken(branch._id);
        await sendLink(ctx, branch, token);
        for (const m of await memberService.getActiveMembersByBranch(branch._id)) {
            const code = await kioskService.ensureCode(m);
            await notify(ctx.api, m, t(langOf(m), 'ki.setupNotice', { branch: branch.name, code }));
        }
    });

    bot.callbackQuery(/^ki_ny:/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        if (!canLink(found.actor)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermission'), show_alert: true });
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await sendLink(ctx, found.branch, await kioskService.newToken(found.branch._id));
    });

    bot.callbackQuery(/^ki_l:/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        if (!canLink(found.actor) || !found.branch.kioskToken) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermission'), show_alert: true });
        await ctx.answerCallbackQuery();
        await sendLink(ctx, found.branch, found.branch.kioskToken);
    });

    // ---- the day-to-day tools: allow the phone, a new code, photos ----

    // the phone for everyone checking in or out at this branch today: its own people and visitors from other branches
    bot.callbackQuery(/^ki_ph:/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        const { actor, branch } = found;
        if (!branch.kioskToken) return ctx.answerCallbackQuery();
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await kioskService.allowPhoneToday(branch._id);
        await ctx.reply(t(ctx.lang, 'ki.phoneAllDone', { branch: branch.name }));
        for (const m of await memberService.getActiveMembersByBranch(branch._id)) {
            if (!m._id.equals(actor._id)) await notify(ctx.api, m, t(langOf(m), 'ki.phoneBranchNotice', { branch: branch.name, manager: actor.name }));
        }
        const updated = await branchService.getBranchById(branch._id);
        if (updated) await home(ctx, actor, updated);
    });

    bot.callbackQuery(/^ki_po:/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await kioskService.stopPhone(found.branch._id);
        await ctx.reply(t(ctx.lang, 'ki.phoneOffDone', { branch: found.branch.name }));
        const updated = await branchService.getBranchById(found.branch._id);
        if (updated) await home(ctx, found.actor, updated);
    });

    bot.callbackQuery(/^ki_(rc|f):/, async (ctx) => {
        const found = await branchOfTap(ctx);
        if (!found) return;
        await ctx.answerCallbackQuery();
        const purpose = ({ ki_rc: 'code', ki_f: 'photos' } as const)[ctx.callbackQuery.data.split(':')[0] as 'ki_rc' | 'ki_f'];
        const view = kioskMemberPickerView(ctx.lang, await memberService.getActiveMembersByBranch(found.branch._id), purpose);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery(/^ki_ra:/, async (ctx) => {
        const found = await memberOfTap(ctx);
        if (!found) return;
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        const code = await kioskService.resetCode(found.member._id);
        await notify(ctx.api, found.member, t(langOf(found.member), 'ki.codeNotice', { code }));
        await ctx.reply(t(ctx.lang, 'ki.codeDone', { name: found.member.name }));
    });

    // a manager sees the shifts at their own branch; bosses and admins every shift of the person
    bot.callbackQuery(/^ki_fm:/, async (ctx) => {
        const found = await memberOfTap(ctx);
        if (!found) return;
        await ctx.answerCallbackQuery();
        const onlyBranch = isBossOrAdmin(found.actor) ? undefined : found.actor.branchId;
        const shifts = await attendanceService.getShiftsWithPhotos(found.member._id, MAX_SHIFTS_LISTED, onlyBranch);
        const view = kioskShiftPickerView(ctx.lang, found.member.name, shifts);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery(/^ki_fs:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const id = oid(ctx.callbackQuery.data.split(':')[1]);
        const shift = actor && id ? await attendanceService.getShiftById(id) : null;
        const branch = actor && shift ? await branchFor(actor, shift.branchId) : null;
        if (!actor || !shift || !branch) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermission'), show_alert: true });
        await ctx.answerCallbackQuery();
        const member = await memberService.getMemberById(shift.memberId);
        const name = member?.name ?? '—';
        const photos: { ref?: string; key: 'ki.photoIn' | 'ki.photoOut'; at?: Date | null }[] = [
            { ref: shift.checkInPhoto, key: 'ki.photoIn', at: shift.checkIn },
            { ref: shift.checkOutPhoto, key: 'ki.photoOut', at: shift.checkOut },
        ];
        for (const p of photos) {
            if (!p.ref || !p.at) continue;
            const at = new Date(p.at);
            const caption = t(ctx.lang, p.key, { name, date: kioskDate(at), time: kioskClock(at), branch: branch.name });
            const file = kioskService.absolutePath(p.ref);
            if (!file || !(await kioskService.photoExists(p.ref))) {
                await ctx.reply(`${caption}\n${t(ctx.lang, 'ki.photoMissing')}`);
                continue;
            }
            await ctx.replyWithPhoto(new InputFile(file), { caption });
        }
    });
}
