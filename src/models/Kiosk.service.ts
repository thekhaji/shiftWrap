import { randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Types } from 'mongoose';
import MemberModel from '../schema/Member.model';
import BranchModel from '../schema/Branch.model';
import { Member } from '../libs/types/member';
import { Branch } from '../libs/types/branch';
import { MemberStatus, MemberType } from '../libs/enums/member.enum';
import { uploadsDir } from '../libs/utils/config';
import { nowInSeoul } from '../libs/utils/time';
import AttendanceService from './Attendance.service';

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_PHOTO_BYTES = 2_000_000;
export const PHOTO_KEEP_MONTHS = 3;   // check-in photos are deleted 3 months after the shift
const CLEANUP_BATCH = 200;

const attendanceService = new AttendanceService();

// The branch tablet: each branch has a secret link, each person a 4-digit code, each tablet check-in a photo.
class KioskService {

    // ---- codes ----

    // the person's code, made on first use: 4 random digits nobody else has
    async ensureCode(member: Pick<Member, '_id' | 'kioskCode'>): Promise<string> {
        if (member.kioskCode) return member.kioskCode;
        return this.newCode(member._id, { $exists: false });
    }

    // a new code; the old one stops working at once
    async resetCode(memberId: Types.ObjectId): Promise<string> {
        return this.newCode(memberId);
    }

    private async newCode(memberId: Types.ObjectId, only?: object): Promise<string> {
        for (let attempt = 0; attempt < 50; attempt++) {
            const code = String(randomInt(1000, 10000));
            try {
                const updated = await MemberModel.findOneAndUpdate(
                    { _id: memberId, ...(only ? { kioskCode: only } : {}) },
                    { $set: { kioskCode: code } },
                    { new: true },
                ).lean<Member>();
                if (updated) return updated.kioskCode!;
                // someone else gave this person a code in the meantime
                const current = await MemberModel.findById(memberId).lean<Member>();
                if (current?.kioskCode) return current.kioskCode;
                throw new Error(`member ${memberId} not found`);
            } catch (err: any) {
                if (err?.code !== 11000) throw err;   // taken by someone else: try another
            }
        }
        throw new Error('no free tablet code');
    }

    // who typed this code: an active employee or manager of any of our branches
    async memberByCode(code: string): Promise<Member | null> {
        if (!/^\d{4}$/.test(code)) return null;
        const member = await MemberModel.findOne({
            kioskCode: code, status: MemberStatus.ACTIVE, type: { $in: [MemberType.USER, MemberType.MANAGER] },
        }).lean<Member>();
        if (!member?.branchId) return null;
        const home = await BranchModel.exists({ _id: member.branchId, guest: { $ne: true } });
        return home ? member : null;
    }

    // ---- the branch link ----

    async branchByToken(token: string): Promise<Branch | null> {
        if (!/^[a-f0-9]{32}$/.test(token)) return null;
        return BranchModel.findOne({ kioskToken: token, guest: { $ne: true } }).lean<Branch>();
    }

    // a new secret for the branch's tablet link; the old link stops working
    async newToken(branchId: Types.ObjectId): Promise<string> {
        const token = randomBytes(16).toString('hex');
        await BranchModel.updateOne({ _id: branchId, guest: { $ne: true } }, { $set: { kioskToken: token } });
        return token;
    }

    // ---- phone check-in exception ----

    // everyone checking in or out at this branch may use the phone until the end of today (Seoul), visitors too
    async allowPhoneToday(branchId: Types.ObjectId): Promise<Date> {
        const now = nowInSeoul();
        const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + DAY_MS);
        await BranchModel.updateOne({ _id: branchId }, { $set: { phoneCheckInUntil: until } });
        return until;
    }

    // back to the tablet before the day is over
    async stopPhone(branchId: Types.ObjectId): Promise<void> {
        await BranchModel.updateOne({ _id: branchId }, { $unset: { phoneCheckInUntil: '' } });
    }

    // ---- photos ----

    // stores a JPEG under uploads/attendance/YYYY-MM/ and returns its path inside the uploads folder
    async savePhoto(memberId: Types.ObjectId, kind: 'in' | 'out', jpeg: Buffer): Promise<string> {
        const now = nowInSeoul();
        const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const reference = `attendance/${month}/${memberId}-${now.getTime()}-${randomBytes(3).toString('hex')}-${kind}.jpg`;   // never the same name twice
        const target = this.absolutePath(reference)!;
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, jpeg);
        return reference;
    }

    async removePhoto(reference: string): Promise<void> {
        const full = this.absolutePath(reference);
        if (full) await fs.unlink(full).catch(() => {});
    }

    // the file on disk, or null if the reference would point outside the uploads folder
    absolutePath(reference: string): string | null {
        const root = path.resolve(uploadsDir());
        const full = path.resolve(root, reference);
        return full.startsWith(root + path.sep) ? full : null;
    }

    async photoExists(reference: string): Promise<boolean> {
        const full = this.absolutePath(reference);
        return !!full && (await fs.stat(full).then(s => s.isFile(), () => false));
    }

    // deletes the photos of shifts that started more than PHOTO_KEEP_MONTHS ago: the files, then the fields.
    // Returns how many shifts were cleaned. The month folders left empty are removed too.
    async deleteOldPhotos(now: Date = nowInSeoul()): Promise<number> {
        const before = photoCutoff(now);
        let cleaned = 0;
        for (;;) {
            const shifts = await attendanceService.getShiftsWithPhotosBefore(before, CLEANUP_BATCH);
            if (shifts.length === 0) break;
            for (const s of shifts) {
                const folders = new Set<string>();
                for (const ref of [s.checkInPhoto, s.checkOutPhoto]) {
                    if (!ref) continue;
                    await this.removePhoto(ref);
                    const full = this.absolutePath(ref);
                    if (full) folders.add(path.dirname(full));
                }
                await attendanceService.clearPhotos(s._id);
                for (const dir of folders) await fs.rmdir(dir).catch(() => {});   // only succeeds once the month's folder is empty
                cleaned++;
            }
        }
        return cleaned;
    }
}

// the same day and time PHOTO_KEEP_MONTHS calendar months earlier (31 May -> the last day of February)
export function photoCutoff(now: Date): Date {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() - PHOTO_KEEP_MONTHS;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month, Math.min(now.getUTCDate(), lastDay), now.getUTCHours(), now.getUTCMinutes()));
}

// The branch where someone checks in decides, not the branch they belong to: a branch with a tablet is checked in
// on the tablet, by its own people and visitors alike, unless a manager allowed the phone there for today.
export function phoneCheckInAllowed(branch: Pick<Branch, 'kioskToken' | 'phoneCheckInUntil'>, now: Date): boolean {
    return !branch.kioskToken || phoneOpenToday(branch, now);
}

// a manager allowed the phone at this branch, and the day is not over yet
export function phoneOpenToday(branch: Pick<Branch, 'phoneCheckInUntil'>, now: Date): boolean {
    return !!branch.phoneCheckInUntil && new Date(branch.phoneCheckInUntil).getTime() > now.getTime();
}

// is this a JPEG image (the tablet always sends one)?
export function isJpeg(data: Buffer): boolean {
    return data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
}

export default KioskService;
