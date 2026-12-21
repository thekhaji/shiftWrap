import { Bot, InputFile } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import AttendanceService from '../models/Attendance.service';
import BranchService from '../models/Branch.service';
import MemberService from '../models/Member.service';
import PayrollService from '../models/Payroll.service';
import { Member } from '../libs/types/member';
import { hasManagerPermission, hasSalaryAccess, isBossOrAdmin, isSalaryManagerOf } from '../libs/utils/permission';
import { reportMonthSeoul } from '../libs/utils/date';
import { allLabels, DEFAULT_LANG, monthNames, t } from '../libs/i18n';
import { buildPlan } from '../libs/utils/reportEdit';
import { formatMoney } from '../libs/utils/payrollChart';
import { checkReady, payrollReportFor, startSubmission } from './submission.controller';
import ExpressService from '../models/Express.service';
import { sendExpressNotice } from './express.controller';
import { sendAdvanceWaiting } from './advance.controller';
import { approvalRequestView, branchPickerView, joinRequestView, payrollStatusView } from '../views/index';

const attendanceService = new AttendanceService();
const branchService = new BranchService();
const memberService = new MemberService();
const payrollService = new PayrollService();
const expressService = new ExpressService();

function hours(minutes: number): string {
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

// managers of a branch, bosses and admins
function canReview(member: Member | null): member is Member {
    return !!member && (hasManagerPermission(member) || isBossOrAdmin(member));
}

export function payrollController(bot: Bot<MyContext>) {

    // everything still waiting for this person's decision, in one place
    bot.hears(allLabels('menu.requests'), async (ctx) => {
        if (!ctx.from) return;
        const actor = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!canReview(actor)) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        const scope = isBossOrAdmin(actor) ? undefined : actor.branchId;
        const branches = new Map((await branchService.getAllBranches()).map(b => [b._id.toString(), b.name]));

        const employees = await memberService.getPendingMembers(scope);
        // a manager can't approve their own edits; the assistant only sees new employee requests
        const submissions = hasSalaryAccess(actor)
            ? (await payrollService.getPending(scope)).filter(s => !s.memberId.equals(actor._id))
            : [];

        // an Express branch's manager also finds the orders still waiting to be sent here
        const expressOrders = actor.branchId && hasManagerPermission(actor) ? await expressService.getPendingForSupplier(actor.branchId) : [];

        // a boss also finds the advances waiting for them: requests, money that did not arrive, repayments to check
        const advances = isBossOrAdmin(actor) ? await sendAdvanceWaiting(ctx.api, actor) : 0;

        if (employees.length === 0 && submissions.length === 0 && expressOrders.length === 0 && advances === 0) {
            await ctx.reply(t(ctx.lang, 'req.none'));
            return;
        }

        for (const e of employees) {
            const branchId = e.branchId!.toString();
            const view = joinRequestView(ctx.lang, e, branches.get(branchId) ?? '', branchId);
            await ctx.reply(view.text, { reply_markup: view.keyboard });
        }

        for (const order of expressOrders) await sendExpressNotice(ctx.api, actor, order);

        const names = new Map((await memberService.getMembersByIds(submissions.map(s => s.memberId))).map(m => [m._id.toString(), m.name]));
        for (const s of submissions) {
            const view = approvalRequestView(ctx.lang, {
                name: names.get(s.memberId.toString()) ?? '—',
                branch: branches.get(s.branchId.toString()) ?? '',
                month: s.month, year: s.year,
                before: hours(s.minutesBefore), after: hours(s.minutesAfter),
                lines: s.changeLines, subId: s._id.toString(), revision: s.revision,
            });
            await ctx.reply(view.text, { reply_markup: view.keyboard });
        }
    });

    // who has submitted last month's report, and whether the branch is closed
    // viewerId: the person looking at it, who is never offered a button to submit their own report
    async function statusFor(lang: MyContext['lang'], branchId: Types.ObjectId, viewerId?: Types.ObjectId) {
        const { year, month } = reportMonthSeoul();
        const branch = await branchService.getBranchById(branchId);
        if (!branch) return null;
        const required = await attendanceService.getMemberIdsForBranchAndMonth(branchId, year, month);
        const members = (await memberService.getMembersByIds(required)).sort((a, b) => a.name.localeCompare(b.name));
        const statuses = await payrollService.getStatuses(branchId, year, month);

        const icon = { APPROVED: '✅', PENDING: '⏳', REJECTED: '❌' } as const;
        const lines = members.map(m => `${icon[statuses.get(m._id.toString()) ?? 'REJECTED']} ${m.name}`);
        const done = members.filter(m => statuses.get(m._id.toString()) === 'APPROVED').length;
        const missing = members
            .filter(m => (statuses.get(m._id.toString()) ?? 'REJECTED') === 'REJECTED' && !(viewerId && m._id.equals(viewerId)))
            .map(m => ({ id: m._id.toString(), name: m.name }));
        const closed = await payrollService.isClosed(branchId, year, month);
        const view = payrollStatusView(lang, {
            branchId: branchId.toString(), branch: branch.name, month, year,
            lines, done, total: members.length, closed, missing,
        });
        return { ...view, closed, year, month, branchName: branch.name };
    }

    // the status message, as it always was; when the month is closed, the payroll file the boss got follows it
    async function sendStatus(ctx: MyContext, branchId: Types.ObjectId, viewerId: Types.ObjectId) {
        const view = await statusFor(ctx.lang, branchId, viewerId);
        if (!view) return;
        await ctx.reply(view.text, { reply_markup: view.keyboard });
        if (!view.closed) return;
        try {
            const { file, count, total } = await payrollReportFor(branchId, view.year, view.month);
            await ctx.replyWithDocument(new InputFile(file, `${view.branchName}_${view.year}-${view.month}.xlsx`), {
                caption: t(ctx.lang, 'sub.ready', { branch: view.branchName, count, month: monthNames(ctx.lang)[view.month - 1], year: view.year, amount: formatMoney(total) }),
            });
        } catch (err) {
            console.error('payroll file for the status screen failed:', err);
        }
    }

    bot.hears(allLabels('menu.payrollStatus'), async (ctx) => {
        if (!ctx.from) return;
        const actor = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!actor || !hasSalaryAccess(actor)) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        if (!isBossOrAdmin(actor)) {
            await sendStatus(ctx, actor.branchId!, actor._id);
            return;
        }
        const { year, month } = reportMonthSeoul();
        const view = branchPickerView(ctx.lang, await branchService.getAllBranches(), year, month, 'ps_branch');
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery(/^ps_branch:/, async (ctx) => {
        await ctx.answerCallbackQuery();
        const actor = await memberService.getMemberByTelegramId(ctx.from.id);
        const branchId = ctx.callbackQuery.data.split(':')[1].split(',')[0];
        // callback data is client-controlled, so check the permission for the requested branch
        if (!actor || !Types.ObjectId.isValid(branchId) || !(isBossOrAdmin(actor) || isSalaryManagerOf(actor, branchId))) return;
        await sendStatus(ctx, new Types.ObjectId(branchId), actor._id);
    });

    // Everyone is confirmed but the month is open: close it now, which also sends the payroll file to the bosses and admins.
    bot.callbackQuery(/^ps_close:/, async (ctx) => {
        const actor = await memberService.getMemberByTelegramId(ctx.from.id);
        const branchId = ctx.callbackQuery.data.split(':')[1];
        if (!actor || !Types.ObjectId.isValid(branchId) || !(isBossOrAdmin(actor) || isSalaryManagerOf(actor, branchId))) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const branchOid = new Types.ObjectId(branchId);
        const branch = await branchService.getBranchById(branchOid);
        const { year, month } = reportMonthSeoul();
        await checkReady(ctx.api, branchOid, branch?.name ?? '', year, month);   // closes only if every employee is confirmed
        const view = await statusFor(ctx.lang, branchOid, actor._id);
        if (!view || !view.closed) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'ps.notReady'), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'ps.closedNow') });
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
        // the file for the person who pressed the button, right under the message
        try {
            const { file, count, total } = await payrollReportFor(branchOid, view.year, view.month);
            await ctx.replyWithDocument(new InputFile(file, `${view.branchName}_${view.year}-${view.month}.xlsx`), {
                caption: t(ctx.lang, 'sub.ready', { branch: view.branchName, count, month: monthNames(ctx.lang)[view.month - 1], year: view.year, amount: formatMoney(total) }),
            });
        } catch (err) {
            console.error('payroll file after closing failed:', err);
        }
    });

    // let the branch change reports again; it closes again once everyone is approved
    bot.callbackQuery(/^ps_reopen:/, async (ctx) => {
        const actor = await memberService.getMemberByTelegramId(ctx.from.id);
        const branchId = ctx.callbackQuery.data.split(':')[1];
        if (!actor || !Types.ObjectId.isValid(branchId) || !(isBossOrAdmin(actor) || isSalaryManagerOf(actor, branchId))) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const { year, month } = reportMonthSeoul();
        await payrollService.reopen(new Types.ObjectId(branchId), year, month);
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'ps.reopened'), show_alert: true });
        const view = await statusFor(ctx.lang, new Types.ObjectId(branchId), actor._id);
        if (view) await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    // Someone has not submitted: their manager (or a boss/admin) submits for them, with the same steps the employee has:
    // the bot sends the employee's file, the manager edits it if needed and sends it back, then submits.
    // One forgetful person cannot hold up the whole branch's payroll.
    bot.callbackQuery(/^ps_force:/, async (ctx) => {
        const actor = await memberService.getMemberByTelegramId(ctx.from.id);
        const [branchId, memberId] = ctx.callbackQuery.data.split(':')[1].split(',');
        // callback data is client-controlled: re-check everything
        if (!actor || !Types.ObjectId.isValid(branchId) || !Types.ObjectId.isValid(memberId)
            || !(isBossOrAdmin(actor) || isSalaryManagerOf(actor, branchId)) || actor._id.equals(memberId)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const branchOid = new Types.ObjectId(branchId);
        const memberOid = new Types.ObjectId(memberId);
        const { year, month } = reportMonthSeoul();

        const employee = await memberService.getMemberById(memberOid);
        const required = await attendanceService.getMemberIdsForBranchAndMonth(branchOid, year, month);
        const status = (await payrollService.getStatuses(branchOid, year, month)).get(memberId);
        const alreadyHandled = !employee || !required.some(id => id.equals(memberOid))
            || (status !== undefined && status !== 'REJECTED') || await payrollService.isClosed(branchOid, year, month);
        if (alreadyHandled) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'reg.alreadyHandled'), show_alert: true });
            const view = await statusFor(ctx.lang, branchOid, actor._id);
            if (view) await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
            return;
        }
        await ctx.answerCallbackQuery();
        await startSubmission(ctx, employee, branchOid, year, month, actor);
    });
}
