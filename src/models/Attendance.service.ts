import AttendanceModel from '../schema/Attendance.model';
import MemberModel from '../schema/Member.model';
import { Attendance } from '../libs/types/attendance';
import Errors, { Message, HttpCode } from '../libs/Errors';
import { Types } from 'mongoose';
import { nowInSeoul } from '../libs/utils/time';
import { monthRange } from '../libs/utils/date';
import { ShiftPlan } from '../libs/utils/reportEdit';

const MAX_SHIFT_HOURS = 20;

class AttendanceService {
    private readonly attendanceModel = AttendanceModel;
    private readonly memberModel = MemberModel;

    async checkIn(telegramId: number, branchId: Types.ObjectId) {
        const member = await this.memberModel.findOne({ telegramId }).lean();
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return this.checkInMember(member, branchId);
    }

    // phone and branch tablet alike: opens a shift at the given branch at the current Seoul time
    async checkInMember(member: { _id: Types.ObjectId; hourlyRate?: number | null }, branchId: Types.ObjectId, photo?: string) {
        if (!member.hourlyRate) throw new Errors(HttpCode.NOT_MODIFIED, Message.NO_RATE_SET);

        // a forgotten checkout (20h+) is closed first; a shift that is really still open means "already checked in".
        // Checked here and not only by the unique index: MongoDB does not accept that index's "$exists: false" filter,
        // so the index is never built and nothing else stops a second open shift.
        if (await this.getFreshOpenShift(member._id)) throw new Errors(HttpCode.CONFLICT, Message.ALREADY_CHECKED_IN);

        try {
            const shift = await this.attendanceModel.create({
                memberId: member._id,
                branchId,
                checkIn: nowInSeoul(),
                hourlyRate: member.hourlyRate,
                ...(photo ? { checkInPhoto: photo } : {}),
            });
            return shift.toObject();
        } catch (err: any) {
            if (err.code === 11000) throw new Errors(HttpCode.CONFLICT, Message.ALREADY_CHECKED_IN);
            throw err;
        }
    }

    async checkOut(telegramId: number, branchId: Types.ObjectId) {
        const member = await this.memberModel.findOne({ telegramId }).lean();
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);
        return this.checkOutMember(member._id);
    }

    // closes the member's open shift, wherever it was opened
    async checkOutMember(memberId: Types.ObjectId, photo?: string) {
        const open = await this.getFreshOpenShift(memberId);
        if (!open) throw new Errors(HttpCode.NOT_FOUND, Message.NO_OPEN_SHIFT);

        // only a still-open shift is closed: a double tap can't move the check-out time
        const closed = await this.attendanceModel.findOneAndUpdate(
            { _id: open._id, checkOut: { $exists: false } },
            { $set: { checkOut: nowInSeoul(), ...(photo ? { checkOutPhoto: photo } : {}) } },
            { new: true }
        );
        if (!closed) throw new Errors(HttpCode.NOT_FOUND, Message.NO_OPEN_SHIFT);
        return closed.toObject();
    }

    // the open shift that still counts (a 20h+ one is closed as forgotten first), or null
    async currentShift(memberId: Types.ObjectId) {
        return this.getFreshOpenShift(memberId);
    }

    // the latest shifts of a member that have a tablet photo, newest first; only at one branch when it is given
    async getShiftsWithPhotos(memberId: Types.ObjectId, limit: number, branchId?: Types.ObjectId): Promise<(Attendance & { _id: Types.ObjectId })[]> {
        return this.attendanceModel
            .find({ memberId, ...(branchId ? { branchId } : {}), $or: [{ checkInPhoto: { $exists: true } }, { checkOutPhoto: { $exists: true } }] })
            .sort({ checkIn: -1 })
            .limit(limit)
            .lean<(Attendance & { _id: Types.ObjectId })[]>();
    }

    // shifts that started before `before` and still have a photo: their photos are due to be deleted
    async getShiftsWithPhotosBefore(before: Date, limit: number): Promise<(Attendance & { _id: Types.ObjectId })[]> {
        return this.attendanceModel
            .find({ checkIn: { $lt: before }, $or: [{ checkInPhoto: { $exists: true } }, { checkOutPhoto: { $exists: true } }] })
            .sort({ checkIn: 1 })
            .limit(limit)
            .lean<(Attendance & { _id: Types.ObjectId })[]>();
    }

    async clearPhotos(shiftId: Types.ObjectId): Promise<void> {
        await this.attendanceModel.updateOne({ _id: shiftId }, { $unset: { checkInPhoto: '', checkOutPhoto: '' } });
    }

    async getShiftById(id: Types.ObjectId): Promise<(Attendance & { _id: Types.ObjectId }) | null> {
        return this.attendanceModel.findById(id).lean<Attendance & { _id: Types.ObjectId }>();
    }

    async getOpenShift(memberId: Types.ObjectId) {
        return this.attendanceModel.findOne({ memberId, checkOut: { $exists: false } }).lean();
    }

    // Returns the member's open shift, or null. A shift open for 20h+ is treated as a
    // forgotten checkout: it is closed with checkOut = null (field present, so it leaves the
    // open-shift unique index, and reports still show it as "No check-out").
    private async getFreshOpenShift(memberId: Types.ObjectId) {
        const open = await this.getOpenShift(memberId);
        if (!open) return null;

        // checkIn is stored as Seoul wall-clock labeled as UTC, so compare against the same clock
        const elapsedHours = (nowInSeoul().getTime() - new Date(open.checkIn).getTime()) / (1000 * 60 * 60);
        if (elapsedHours < MAX_SHIFT_HOURS) return open;

        await this.attendanceModel.updateOne({ _id: open._id }, { $set: { checkOut: null } });
        return null;
    }

    async getMemberReport(telegramId: number, month: number, year: number): Promise<Attendance[]> {
        const member = await this.memberModel.findOne({ telegramId });
        if (!member) throw new Errors(HttpCode.NOT_FOUND, Message.NO_DATA_FOUND);

        const { start, end } = monthRange(year, month);

        return this.attendanceModel
            .find({ memberId: member._id, checkIn: { $gte: start, $lt: end } })
            .sort({ checkIn: 1 })
            .lean();
    }

    async getBranchIdsForMemberAndMonth(memberId: Types.ObjectId, year: number, month: number): Promise<Types.ObjectId[]> {
        const { start, end } = monthRange(year, month);

        return this.attendanceModel.distinct('branchId', {
            memberId,
            checkIn: { $gte: start, $lt: end },
        });
    }

    async getShiftsForMemberBranchAndMonth(memberId: Types.ObjectId, branchId: Types.ObjectId, year: number, month: number) {
        const { start, end } = monthRange(year, month);

        return this.attendanceModel
            .find({ memberId, branchId, checkIn: { $gte: start, $lt: end } })
            .sort({ checkIn: 1 })
            .lean();
    }

    async getMemberIdsForBranchAndMonth(branchId: Types.ObjectId, year: number, month: number): Promise<Types.ObjectId[]> {
        const { start, end } = monthRange(year, month);

        return this.attendanceModel.distinct('memberId', {
            branchId,
            checkIn: { $gte: start, $lt: end },
        });
    }

    // Money paid per month of `year` (index 0 = January): closed shifts only, at the rate
    // snapshotted on each shift. Months use the same Seoul-as-UTC convention as the reports.
    async getMonthlyPayroll(year: number, branchId?: Types.ObjectId): Promise<number[]> {
        const { start } = monthRange(year, 1);
        const { end } = monthRange(year, 12);
        const rows = await this.attendanceModel.aggregate([
            {
                $match: {
                    ...(branchId ? { branchId } : {}),
                    checkIn: { $gte: start, $lt: end },
                    checkOut: { $type: 'date' },
                },
            },
            {
                $group: {
                    _id: { $month: '$checkIn' },
                    // hours between the times rounded to the nearest hour, like shiftMinutes(): the paid total matches the wage printed on each sheet
                    total: { $sum: { $multiply: [{ $subtract: [roundedHour('$checkOut'), roundedHour('$checkIn')] }, '$hourlyRate'] } },
                },
            },
        ]);
        const months = new Array<number>(12).fill(0);
        for (const r of rows) months[r._id - 1] = Math.round(r.total);
        return months;
    }

    // Applies an employee's confirmed edits. Every write is scoped to this member and branch.
    async applyShiftPlan(memberId: Types.ObjectId, branchId: Types.ObjectId, plan: ShiftPlan, hourlyRate?: number): Promise<void> {
        for (const id of plan.deletes) {
            await this.attendanceModel.deleteOne({ _id: id, memberId, branchId });
        }
        for (const u of plan.updates) {
            await this.attendanceModel.updateOne(
                { _id: u.id, memberId, branchId },
                { $set: { checkIn: u.checkIn, ...(u.checkOut ? { checkOut: u.checkOut } : {}) } }
            );
        }
        if (plan.creates.length > 0 && hourlyRate) {
            await this.attendanceModel.insertMany(
                plan.creates.map(c => ({ memberId, branchId, checkIn: c.checkIn, checkOut: c.checkOut, hourlyRate }))
            );
        }
    }

    // the member's latest shift, open or closed: the one their checklist ticks belong to
    async getLatestShift(memberId: Types.ObjectId): Promise<Attendance & { _id: Types.ObjectId } | null> {
        return this.attendanceModel.findOne({ memberId }).sort({ checkIn: -1 }).lean<Attendance & { _id: Types.ObjectId }>();
    }

    // who is checked in at the branch right now
    async getOpenMemberIds(branchId: Types.ObjectId): Promise<Types.ObjectId[]> {
        return this.attendanceModel.distinct('memberId', { branchId, checkOut: { $exists: false } });
    }

    // check-outs between `from` and `to` (Seoul wall-clock) whose task summary was never sent
    async getShiftsWithoutTaskSummary(from: Date, to: Date) {
        return this.attendanceModel
            .find({ checkOut: { $type: 'date', $gte: from, $lte: to }, taskSummaryAt: { $exists: false } })
            .lean<(Attendance & { _id: Types.ObjectId })[]>();
    }

    // true for the one caller that gets to send this shift's summary
    async claimTaskSummary(shiftId: Types.ObjectId): Promise<boolean> {
        const res = await this.attendanceModel.updateOne(
            { _id: shiftId, taskSummaryAt: { $exists: false } },
            { $set: { taskSummaryAt: nowInSeoul() } }
        );
        return res.modifiedCount === 1;
    }

    // Earliest shift on record for a member — bounds how far back the "old reports" month picker goes.
    async getFirstCheckInDate(memberId: Types.ObjectId): Promise<Date | null> {
        const earliest = await this.attendanceModel
            .findOne({ memberId })
            .sort({ checkIn: 1 })
            .lean();
        return earliest ? earliest.checkIn : null;
    }
}

export default AttendanceService;

// a time as a count of whole hours, rounded like roundToHour(): seconds dropped, from :30 up
function roundedHour(field: string) {
    return { $floor: { $divide: [{ $add: [{ $floor: { $divide: [{ $toLong: field }, 60000] } }, 30] }, 60] } };
}
