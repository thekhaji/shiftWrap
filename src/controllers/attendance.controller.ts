import { Bot } from 'grammy';
import { MyContext } from '../server';
import AttendanceService from '../models/Attendance.service';
import { askLocationView } from '../views/index';
import Errors from '../libs/Errors';
import { allLabels, errorText, t } from '../libs/i18n';
import BranchService from '../models/Branch.service';
import { showShiftTasks } from './task.controller';
import MemberService from '../models/Member.service';
import KioskService, { phoneCheckInAllowed } from '../models/Kiosk.service';
import { nowInSeoul } from '../libs/utils/time';

const attendanceService = new AttendanceService();
const branchService = new BranchService();
const memberService = new MemberService();
const kioskService = new KioskService();

export function attendanceController(bot: Bot<MyContext>) {
    bot.hears(allLabels('menu.checkIn'), async (ctx) => {
        if (!ctx.from) return;
        ctx.session.awaitingAction = "checkin";
        ctx.session.awaitingSince = Date.now();
        const view = askLocationView(ctx.lang);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.hears(allLabels('menu.checkOut'), async (ctx) => {
        if (!ctx.from) return;
        ctx.session.awaitingAction = "checkout";
        ctx.session.awaitingSince = Date.now();
        const view = askLocationView(ctx.lang);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.on("message:location", async (ctx, next) => {
        if (!ctx.from) return;

        const action = ctx.session.awaitingAction;
        if (action !== "checkin" && action !== "checkout") return next();

        const since = ctx.session.awaitingSince ?? 0;
        const expired = Date.now() - since > 60_000;

        ctx.session.awaitingAction = undefined;
        ctx.session.awaitingSince = undefined;

        if (expired) {
            await ctx.reply(t(ctx.lang, 'common.timeout'));
            return;
        }

        const { latitude, longitude } = ctx.message.location;

        try {
            const nearestBranch = await branchService.findNearestBranch(latitude, longitude);
            // a branch with a tablet: check in there (visitors from other branches too), unless the phone is allowed there today
            if (!phoneCheckInAllowed(nearestBranch.branch, nowInSeoul())) {
                const member = await memberService.getMemberByTelegramId(ctx.from.id);
                const code = member ? await kioskService.ensureCode(member) : '—';
                await ctx.reply(t(ctx.lang, 'ki.useTablet', { branch: nearestBranch.branch.name, code }));
                return;
            }
            if (action === "checkin") {
                const shift = await attendanceService.checkIn(ctx.from.id, nearestBranch.branch._id);
                await ctx.reply(t(ctx.lang, 'att.started', { time: new Date(shift.checkIn).toLocaleTimeString(undefined, { timeZone: 'UTC' }) }));
                await showShiftTasks(ctx, shift, 'in');   // today's checklist
            } else {
                const shift = await attendanceService.checkOut(ctx.from.id, nearestBranch.branch._id);
                await ctx.reply(t(ctx.lang, 'att.ended', { time: new Date(shift.checkOut!).toLocaleTimeString(undefined, { timeZone: 'UTC' }) }));
                await showShiftTasks(ctx, shift, 'out');   // "did you do any of these?" before the managers get the summary
            }
        } catch (err) {
            if (err instanceof Errors) {
                await ctx.reply(errorText(ctx.lang, err.message));
            } else {
                console.error("attendance error:", err);
                await ctx.reply(t(ctx.lang, 'common.errorShort'));
            }
        }
    });
}