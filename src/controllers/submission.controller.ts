import { Api, Bot, InlineKeyboard, InputFile } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import AttendanceService from '../models/Attendance.service';
import BranchService from '../models/Branch.service';
import MemberService from '../models/Member.service';
import PayrollService from '../models/Payroll.service';
import ReportService from '../models/Report.service';
import { Attendance } from '../libs/types/attendance';
import { Member } from '../libs/types/member';
import { MemberStatus, MemberType } from '../libs/enums/member.enum';
import { allLabels, DEFAULT_LANG, monthNames, t } from '../libs/i18n';
import { buildPlan, readEditedReport, ShiftPlan } from '../libs/utils/reportEdit';
import { formatMoney } from '../libs/utils/payrollChart';
import { reportMonthSeoul } from '../libs/utils/date';
import { approvalRequestView, branchPickerView } from '../views/index';
import { isAssistant, isBossOrAdmin, isSalaryManagerOf } from '../libs/utils/permission';

const attendanceService = new AttendanceService();
const branchService = new BranchService();
const memberService = new MemberService();
const payrollService = new PayrollService();
const reportService = new ReportService();

const MAX_FILE_BYTES = 5_000_000;
const MAX_LISTED_CHANGES = 10;

function hours(minutes: number): string {
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

// boss and admin are not paid by the hour here, so they don't submit reports
function canSubmit(member: Member | null): member is Member {
    return !!member && member.status === MemberStatus.ACTIVE
        && (member.type === MemberType.USER || member.type === MemberType.MANAGER);
}

// when the last employee is approved the branch becomes ready and bosses are told, once
export async function checkReady(api: Api, branchId: Types.ObjectId, branchName: string, year: number, month: number) {
    const required = await attendanceService.getMemberIdsForBranchAndMonth(branchId, year, month);
    if (await payrollService.markReadyIfComplete(branchId, year, month, required)) {
        await deliverPayrollReport(api, branchId, branchName, year, month);
    }
}

// Send the finished payroll file to the bosses and admins and remember that it arrived. If it did not (an error, nobody reachable,
// the bot restarting), the branch stays "not notified" and the retry below sends it again.
async function deliverPayrollReport(api: Api, branchId: Types.ObjectId, branchName: string, year: number, month: number) {
    try {
        const reached = await notifyBossesReady(api, branchName, branchId, year, month);
        if (reached > 0) await payrollService.markNotified(branchId, year, month);
        else console.error(`payroll report of ${branchName} ${year}-${month}: no boss or admin could be reached, will retry`);
    } catch (err) {
        console.error(`payroll report of ${branchName} ${year}-${month} failed, will retry:`, err);
    }
}

// every 10 minutes: closed branches whose file never reached a boss are sent again
export function startPayrollRetries(bot: Bot<MyContext>) {
    async function run() {
        try {
            for (const p of await payrollService.getUnnotified()) {
                const branch = await branchService.getBranchById(p.branchId);
                if (branch) await deliverPayrollReport(bot.api, p.branchId, branch.name, p.year, p.month);
            }
        } catch (err) {
            console.error('payroll retry run failed:', err);
        }
    }
    run();
    setInterval(run, 10 * 60 * 1000).unref();
}

// The finished payroll report of a branch for one month: the Excel file with every employee, and the total to pay.
export async function payrollReportFor(branchId: Types.ObjectId, year: number, month: number) {
    const memberIds = await attendanceService.getMemberIdsForBranchAndMonth(branchId, year, month);
    const members = await memberService.getMembersByIds(memberIds);
    const shiftsByMember = new Map<string, Attendance[]>();
    await Promise.all(members.map(async (m) => {
        shiftsByMember.set(m._id.toString(), await attendanceService.getShiftsForMemberBranchAndMonth(m._id, branchId, year, month));
    }));
    const file = await reportService.generateBranchReportFile(members, shiftsByMember, year, month);
    const total = (await attendanceService.getMonthlyPayroll(year, branchId))[month - 1];
    return { file, count: members.length, total };
}

// every employee of the branch has submitted: bosses and admins get the payroll report; returns how many received it
export async function notifyBossesReady(api: Api, branchName: string, branchId: Types.ObjectId, year: number, month: number, recipients?: Member[]): Promise<number> {
    const { file, count, total } = await payrollReportFor(branchId, year, month);
    let reached = 0;

    for (const boss of recipients ?? await memberService.getBossesAndAdmins()) {
        const lang = boss.language ?? DEFAULT_LANG;
        const caption = t(lang, 'sub.ready', {
            branch: branchName, count, month: monthNames(lang)[month - 1], year, amount: formatMoney(total),
        });
        const ok = await api.sendDocument(boss.telegramId, new InputFile(file, `${branchName}_${year}-${month}.xlsx`), { caption })
            .then(() => true)
            .catch((err) => { console.error(`payroll ready notice to ${boss.telegramId} failed: ${err.description ?? err.message}`); return false; });
        if (ok) reached++;
    }
    return reached;
}

// Starts the submission steps: the file to check and edit, then send back. The same steps whether an employee
// submits their own report or their manager does it for them (`onBehalf` is then the manager).
export async function startSubmission(ctx: MyContext, subject: Member, branchId: Types.ObjectId, year: number, month: number, onBehalf?: Member) {
    const names = monthNames(ctx.lang);
    const branch = await branchService.getBranchById(branchId);
    if (!branch) return;
    if (await payrollService.isClosed(branchId, year, month)) {
        await ctx.reply(t(ctx.lang, 'sub.locked', { month: names[month - 1], year }));
        return;
    }
    const shifts = await attendanceService.getShiftsForMemberBranchAndMonth(subject._id, branchId, year, month);
    if (shifts.length === 0) {
        await ctx.reply(t(ctx.lang, 'report.noData'));
        return;
    }

    const file = await reportService.generateSubmissionFile(subject, shifts, branchId.toString(), year, month);
    ctx.session.submitReport = { branchId: branchId.toString(), year, month, ...(onBehalf ? { forMemberId: subject._id.toString() } : {}) };

    let caption = onBehalf
        ? t(ctx.lang, 'sub.captionFor', { name: subject.name, month: names[month - 1], year, branch: branch.name })
        : t(ctx.lang, 'sub.caption', { month: names[month - 1], year, branch: branch.name });
    if (!onBehalf && await payrollService.hasSubmitted(subject._id, branchId, year, month)) {
        caption = `${t(ctx.lang, 'sub.alreadyNote')}\n\n${caption}`;
    }
    const keyboard = new InlineKeyboard()
        .text(t(ctx.lang, 'sub.btnAsIs'), 'sub_as_is')
        .text(t(ctx.lang, 'common.cancel'), 'sub_cancel');
    await ctx.replyWithDocument(new InputFile(file, `${subject.name}_${month}_${year}.xlsx`), { caption, reply_markup: keyboard });
}

export function submissionController(bot: Bot<MyContext>) {

    // Whose report this session is about, and who may submit it: the employee for themselves,
    // or the branch's manager (a boss or admin) for an employee who has not submitted.
    async function resolveSubject(ctx: MyContext, state: NonNullable<MyContext['session']['submitReport']>) {
        const actor = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id) : null;
        if (!actor) return null;
        if (!state.forMemberId) return canSubmit(actor) ? { actor, subject: actor, onBehalf: false } : null;
        const subject = Types.ObjectId.isValid(state.forMemberId) ? await memberService.getMemberById(new Types.ObjectId(state.forMemberId)) : null;
        if (!subject || !canSubmit(subject) || actor._id.equals(subject._id)) return null;
        if (!(isBossOrAdmin(actor) || isSalaryManagerOf(actor, state.branchId))) return null;
        return { actor, subject, onBehalf: true };
    }

    bot.hears(allLabels('menu.submitReport'), async (ctx) => {
        if (!ctx.from) return;
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!canSubmit(member)) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        const { year, month } = reportMonthSeoul();
        const branchIds = await attendanceService.getBranchIdsForMemberAndMonth(member._id, year, month);
        if (branchIds.length === 0) {
            await ctx.reply(t(ctx.lang, 'report.noData'));
            return;
        }
        if (branchIds.length === 1) {
            await startSubmission(ctx, member, branchIds[0], year, month);
            return;
        }
        const view = branchPickerView(ctx.lang, await branchService.getBranchesByIds(branchIds), year, month, 'submit_branch');
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery(/^submit_branch:/, async (ctx) => {
        await ctx.answerCallbackQuery();
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!canSubmit(member)) return;
        // callback data is client-controlled: the month is recomputed and the branch must be one they worked at
        const { year, month } = reportMonthSeoul();
        const branchId = ctx.callbackQuery.data.split(':')[1].split(',')[0];
        const branchIds = await attendanceService.getBranchIdsForMemberAndMonth(member._id, year, month);
        const chosen = branchIds.find(id => id.toString() === branchId);
        if (chosen) await startSubmission(ctx, member, chosen, year, month);
    });

    // the employee sends the edited file back
    bot.on('message:document', async (ctx, next) => {
        const state = ctx.session.submitReport;
        if (!state) return next();
        const who = await resolveSubject(ctx, state);
        if (!who) return;
        const member = who.subject;

        const doc = ctx.message.document;
        if (!doc.file_name?.toLowerCase().endsWith('.xlsx') || (doc.file_size ?? 0) > MAX_FILE_BYTES) {
            await ctx.reply(t(ctx.lang, 'sub.sendXlsx'));
            return;
        }
        const branchId = new Types.ObjectId(state.branchId);
        if (await payrollService.isClosed(branchId, state.year, state.month)) {
            ctx.session.submitReport = undefined;
            await ctx.reply(t(ctx.lang, 'sub.locked', { month: monthNames(ctx.lang)[state.month - 1], year: state.year }));
            return;
        }

        let buffer: Buffer;
        try {
            const file = await ctx.api.getFile(doc.file_id);
            const res = await fetch(`https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${file.file_path}`);
            if (!res.ok) throw new Error(`download failed: ${res.status}`);
            buffer = Buffer.from(await res.arrayBuffer());
        } catch (err) {
            console.error("report download failed:", err);
            await ctx.reply(t(ctx.lang, 'sub.unreadable'));
            return;
        }

        const parsed = await readEditedReport(buffer, `shiftwrap:${member._id}:${state.branchId}:${state.year}:${state.month}`);
        if ('error' in parsed) {
            await ctx.reply(t(ctx.lang, parsed.error === 'wrongFile' ? 'sub.wrongFile' : 'sub.unreadable'));
            return;
        }
        const shifts = await attendanceService.getShiftsForMemberBranchAndMonth(member._id, branchId, state.year, state.month);
        const result = buildPlan(parsed.rows, shifts, state.year, state.month, member.hourlyRate);
        if ('errors' in result) {
            const list = result.errors.slice(0, MAX_LISTED_CHANGES).map(e => t(ctx.lang, e.key, { row: e.row })).join('\n');
            await ctx.reply(t(ctx.lang, 'sub.errors', { list }));
            return;
        }

        const plan = result.plan;
        state.plan = plan;
        const keyboard = new InlineKeyboard()
            .text(t(ctx.lang, 'sub.btnSubmit'), 'sub_confirm')
            .text(t(ctx.lang, 'common.cancel'), 'sub_cancel');
        if (plan.changeCount === 0) {
            await ctx.reply(t(ctx.lang, 'sub.noChangesFound'), { reply_markup: keyboard });
            return;
        }
        await ctx.reply(t(ctx.lang, 'sub.summary', {
            n: plan.changeCount,
            list: changeList(plan),
            before: hours(plan.minutesBefore),
            after: hours(plan.minutesAfter),
        }), { reply_markup: keyboard });
    });

    bot.callbackQuery('sub_cancel', async (ctx) => {
        ctx.session.submitReport = undefined;
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
        await ctx.reply(t(ctx.lang, 'common.cancelled'));
    });

    // submit the report exactly as it is in the database
    bot.callbackQuery('sub_as_is', async (ctx) => {
        const state = ctx.session.submitReport;
        const who = state ? await resolveSubject(ctx, state) : null;
        if (!state || !who) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'sub.expired'), show_alert: true });
            return;
        }
        const shifts = await attendanceService.getShiftsForMemberBranchAndMonth(who.subject._id, new Types.ObjectId(state.branchId), state.year, state.month);
        const result = buildPlan([], shifts, state.year, state.month, who.subject.hourlyRate);
        if ('errors' in result) return;
        await ctx.answerCallbackQuery();
        await finalize(ctx, who, result.plan);
    });

    // submit the edited file that was checked a moment ago
    bot.callbackQuery('sub_confirm', async (ctx) => {
        const state = ctx.session.submitReport;
        const who = state ? await resolveSubject(ctx, state) : null;
        const plan = state?.plan;
        if (!who || !plan) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'sub.expired'), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery();
        await finalize(ctx, who, plan);
    });

    function changeList(plan: ShiftPlan): string {
        const lines = plan.changeLines.slice(0, MAX_LISTED_CHANGES);
        if (plan.changeLines.length > lines.length) lines.push(`… +${plan.changeLines.length - lines.length}`);
        return lines.join('\n');
    }

    // the branch's main manager (not the assistant, not the submitter); with none, bosses and admins
    async function approversFor(branchId: Types.ObjectId, submitter: Member): Promise<Member[]> {
        const managers = (await memberService.getManagersByBranch(branchId)).filter(m => m.telegramId !== submitter.telegramId && !isAssistant(m));
        return managers.length ? managers : await memberService.getBossesAndAdmins();
    }

    async function finalize(ctx: MyContext, who: { actor: Member; subject: Member; onBehalf: boolean }, plan: ShiftPlan) {
        const member = who.subject;
        const state = ctx.session.submitReport!;
        ctx.session.submitReport = undefined; // a second tap on the button finds nothing to submit
        const { year, month } = state;
        const branchId = new Types.ObjectId(state.branchId);
        const names = monthNames(ctx.lang);

        if (await payrollService.isClosed(branchId, year, month)) {
            await ctx.reply(t(ctx.lang, 'sub.locked', { month: names[month - 1], year }));
            return;
        }

        const branch = await branchService.getBranchById(branchId);
        const branchName = branch?.name ?? '';
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});

        if (who.onBehalf) {
            // the manager is the one who decides: the edits (if any) are applied now and the report counts as approved
            if (plan.changeCount > 0) {
                try {
                    await attendanceService.applyShiftPlan(member._id, branchId, plan, member.hourlyRate);
                } catch (err) {
                    console.error("applying the manager's edits failed:", err);
                    await ctx.reply(t(ctx.lang, 'common.errorShort'));
                    return;
                }
            }
            await payrollService.saveSubmission({ memberId: member._id, branchId, year, month, status: 'APPROVED', plan, decidedBy: who.actor._id });
            const total = hours(plan.minutesAfter);
            await ctx.reply(t(ctx.lang, 'sub.submittedFor', { name: member.name, hours: total }));
            const lang = member.language ?? DEFAULT_LANG;
            await ctx.api.sendMessage(member.telegramId, t(lang, 'sub.forEmployee', { month: monthNames(lang)[month - 1], year, hours: total }))
                .catch((err) => console.error(`submission-for notice to ${member.telegramId} failed:`, err));
            await checkReady(ctx.api, branchId, branchName, year, month);
            return;
        }

        if (plan.changeCount > 0) {
            // edits change pay, so a manager decides; nothing is applied until then
            const saved = await payrollService.saveSubmission({ memberId: member._id, branchId, year, month, status: 'PENDING', plan });
            await ctx.reply(t(ctx.lang, 'sub.sentForApproval'));
            for (const r of await approversFor(branchId, member)) {
                const view = approvalRequestView(r.language ?? DEFAULT_LANG, {
                    name: member.name, branch: branchName, month, year,
                    before: hours(plan.minutesBefore), after: hours(plan.minutesAfter),
                    lines: plan.changeLines, subId: saved._id.toString(), revision: saved.revision,
                });
                await ctx.api.sendMessage(r.telegramId, view.text, { reply_markup: view.keyboard })
                    .catch((err) => console.error(`approval request to ${r.telegramId} failed:`, err));
            }
            return;
        }

        await payrollService.saveSubmission({ memberId: member._id, branchId, year, month, status: 'APPROVED', plan });
        await ctx.reply(t(ctx.lang, 'sub.submitted'));
        await notifyApprovers(ctx, member, branchName, branchId, year, month, plan);
        await checkReady(ctx.api, branchId, branchName, year, month);
    }

    // the report was handed in unchanged: managers just get to see it
    async function notifyApprovers(ctx: MyContext, member: Member, branchName: string, branchId: Types.ObjectId, year: number, month: number, plan: ShiftPlan) {
        const recipients = await approversFor(branchId, member);
        const shifts = await attendanceService.getShiftsForMemberBranchAndMonth(member._id, branchId, year, month);
        const file = await reportService.generateReportFile(member, shifts, year, month);

        for (const r of recipients) {
            const lang = r.language ?? DEFAULT_LANG;
            const caption = `${t(lang, 'sub.notice', {
                name: member.name, branch: branchName, month: monthNames(lang)[month - 1], year, hours: hours(plan.minutesAfter),
            })}\n${t(lang, 'sub.noChanges')}`;
            await ctx.api.sendDocument(r.telegramId, new InputFile(file, `${member.name}_${month}_${year}.xlsx`), { caption })
                .catch((err) => console.error(`submission notice to ${r.telegramId} failed:`, err));
        }
    }

    // a manager (not the submitter), boss or admin answers an edit request
    bot.callbackQuery(/^sub_(ok|no):/, async (ctx) => {
        const approve = ctx.callbackQuery.data.startsWith('sub_ok:');
        const [, subId, revision] = ctx.callbackQuery.data.split(':');
        const actor = await memberService.getMemberByTelegramId(ctx.from.id);
        const sub = await payrollService.getSubmissionById(subId);
        if (!actor || !sub || !(isBossOrAdmin(actor) || isSalaryManagerOf(actor, sub.branchId.toString())) || actor._id.equals(sub.memberId)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const decided = await payrollService.decide(sub._id, Number(revision), approve ? 'APPROVED' : 'REJECTED', actor._id);
        if (!decided) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'reg.alreadyHandled'), show_alert: true });
            await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
            return;
        }
        const employee = await memberService.getMemberById(sub.memberId);
        if (!employee) return;

        if (approve) {
            try {
                await attendanceService.applyShiftPlan(sub.memberId, sub.branchId, sub.plan as ShiftPlan, employee.hourlyRate);
            } catch (err) {
                console.error("applying approved report failed:", err);
                await payrollService.markPending(sub._id); // still waiting, the manager can press again
                await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.errorShort'), show_alert: true });
                return;
            }
        }
        await ctx.answerCallbackQuery();
        await ctx.editMessageText(t(ctx.lang, approve ? 'sub.approvedDone' : 'sub.rejectedDone', { name: employee.name })).catch(() => {});
        await ctx.api.sendMessage(employee.telegramId, t(employee.language ?? DEFAULT_LANG, approve ? 'sub.approvedEmployee' : 'sub.rejectedEmployee'))
            .catch((err) => console.error(`decision notice to ${employee.telegramId} failed:`, err));

        if (approve) {
            const branch = await branchService.getBranchById(sub.branchId);
            await checkReady(ctx.api, sub.branchId, branch?.name ?? '', sub.year, sub.month);
        }
    });

}
