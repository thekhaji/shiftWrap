import dotenv from 'dotenv';
dotenv.config();
import mongoose from 'mongoose';
import { Api } from 'grammy';
import PayrollPeriodModel from '../schema/PayrollPeriod.model';
import BranchService from '../models/Branch.service';
import MemberService from '../models/Member.service';
import PayrollService from '../models/Payroll.service';
import { notifyBossesReady } from '../controllers/submission.controller';
import { reportMonthSeoul } from '../libs/utils/date';

// Sends the payroll file of every CLOSED branch again.
//   node dist/scripts/resendPayroll.js                         all bosses and admins, for the current report month
//   node dist/scripts/resendPayroll.js --month 2026-11         another month
//   node dist/scripts/resendPayroll.js --to 123456789          only to this Telegram id (it must have pressed Start in the bot)
//   node dist/scripts/resendPayroll.js --dry                   only list what would be sent
function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
    const dry = process.argv.includes('--dry');
    const monthArg = arg('month');
    const picked = monthArg && /^\d{4}-\d{1,2}$/.test(monthArg) ? { year: Number(monthArg.split('-')[0]), month: Number(monthArg.split('-')[1]) } : reportMonthSeoul();
    const toId = arg('to') ? Number(arg('to')) : undefined;

    await mongoose.connect(process.env.MONGO_URL as string);
    console.log('MongoDB connected');
    const api = new Api(process.env.BOT_TOKEN as string);
    const branchService = new BranchService();
    const memberService = new MemberService();
    const payrollService = new PayrollService();

    let recipients;
    if (toId !== undefined) {
        const member = await memberService.getMemberByTelegramId(toId);
        if (!member) throw new Error(`no member with Telegram id ${toId}`);
        recipients = [member];
    }

    const periods = await PayrollPeriodModel.find({ year: picked.year, month: picked.month }).lean();
    console.log(`${periods.length} closed branch(es) for ${picked.year}-${picked.month}`);
    for (const p of periods) {
        const branch = await branchService.getBranchById(p.branchId);
        if (!branch) continue;
        if (dry) {
            console.log(`would send: ${branch.name}`);
            continue;
        }
        const reached = await notifyBossesReady(api, branch.name, p.branchId, picked.year, picked.month, recipients);
        console.log(`${branch.name}: sent to ${reached} person(s)`);
        if (reached > 0 && !recipients) await payrollService.markNotified(p.branchId, picked.year, picked.month);
    }
    await mongoose.disconnect();
}

main().catch((err) => {
    console.error('resend failed:', err);
    process.exit(1);
});
