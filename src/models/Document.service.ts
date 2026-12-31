import { Api } from 'grammy';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { Types } from 'mongoose';
import EmployeeDocumentModel, { DocFile, EmployeeDocument } from '../schema/EmployeeDocument.model';
import { uploadsDir } from '../libs/utils/config';
import { DocKind, MAX_DOC_BYTES, REMIND_DAYS, seoulToday } from '../libs/utils/documents';

const FOLDER = 'documents';
const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000;

// Employees' ID cards, work permits and health check-ups. The files are kept on the server
// (uploads/documents/<memberId>/…), never only in Telegram, and are deleted when replaced.
class DocumentService {
    absolutePath(reference: string): string | null {
        const root = path.resolve(uploadsDir());
        const full = path.resolve(root, reference);
        return full.startsWith(root + path.sep) ? full : null;
    }

    // downloads a file the member sent to the bot and stores it; returns its path inside the uploads folder
    async saveFromTelegram(api: Api, memberId: Types.ObjectId, kind: DocKind, part: DocFile['part'], fileId: string, ext: string): Promise<string> {
        const file = await api.getFile(fileId);
        if ((file.file_size ?? 0) > MAX_DOC_BYTES) throw new Error('document too large');
        const res = await fetch(`https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${file.file_path}`);
        if (!res.ok) throw new Error(`document download failed: ${res.status}`);
        const data = Buffer.from(await res.arrayBuffer());
        if (data.length > MAX_DOC_BYTES) throw new Error('document too large');
        return this.saveBytes(memberId, kind, part, data, ext);
    }

    async saveBytes(memberId: Types.ObjectId, kind: DocKind, part: DocFile['part'], data: Buffer, ext: string): Promise<string> {
        const reference = `${FOLDER}/${memberId}/${kind.toLowerCase()}-${part}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
        const target = this.absolutePath(reference)!;
        await fs.mkdir(path.dirname(target), { recursive: true });
        const temp = `${target}.tmp`;
        await fs.writeFile(temp, data);
        await fs.rename(temp, target);
        return reference;
    }

    async removeFile(reference: string): Promise<void> {
        const full = this.absolutePath(reference);
        if (full) await fs.unlink(full).catch(() => {});
    }

    async fileExists(reference: string): Promise<boolean> {
        const full = this.absolutePath(reference);
        return !!full && (await fs.stat(full).then(s => s.isFile()).catch(() => false));
    }

    // stores the new paper in place of the old one, whose files are then deleted; reminders start again for the new date
    async replace(memberId: Types.ObjectId, kind: DocKind, files: DocFile[], expiresAt: Date): Promise<EmployeeDocument> {
        const before = await EmployeeDocumentModel.findOneAndUpdate(
            { memberId, kind },
            { $set: { files, expiresAt }, $unset: { remindedDays: '' } },
            { upsert: true, new: false }
        ).lean<EmployeeDocument>();
        const kept = new Set(files.map(f => f.path));
        for (const f of before?.files ?? []) if (!kept.has(f.path)) await this.removeFile(f.path);
        return (await this.get(memberId, kind))!;
    }

    async get(memberId: Types.ObjectId, kind: DocKind): Promise<EmployeeDocument | null> {
        return EmployeeDocumentModel.findOne({ memberId, kind }).lean<EmployeeDocument>();
    }

    async forMember(memberId: Types.ObjectId): Promise<EmployeeDocument[]> {
        return EmployeeDocumentModel.find({ memberId }).lean<EmployeeDocument[]>();
    }

    async forMembers(memberIds: Types.ObjectId[]): Promise<EmployeeDocument[]> {
        return EmployeeDocumentModel.find({ memberId: { $in: memberIds } }).lean<EmployeeDocument[]>();
    }

    // papers whose first reminder (30 days before) has started, oldest end date first
    async endingBy(today: Date = seoulToday()): Promise<EmployeeDocument[]> {
        const until = new Date(today.getTime() + REMIND_DAYS[0] * 86_400_000);
        return EmployeeDocumentModel.find({ expiresAt: { $lte: until } }).sort({ expiresAt: 1 }).lean<EmployeeDocument[]>();
    }

    // claims a reminder so it is sent once, even with two bot instances or a restart in between
    async claimReminder(id: Types.ObjectId, expiresAt: Date, days: number): Promise<boolean> {
        const res = await EmployeeDocumentModel.updateOne(
            { _id: id, expiresAt, $or: [{ remindedDays: { $exists: false } }, { remindedDays: { $gt: days } }] },
            { $set: { remindedDays: days } }
        );
        return res.modifiedCount === 1;
    }

    // Files an upload left behind: someone sent the front of the ID card and then walked away, or the bot restarted.
    // Anything in the documents folder that no paper points to and is older than a day is deleted.
    async deleteOrphans(now: number = Date.now()): Promise<number> {
        const root = this.absolutePath(FOLDER);
        if (!root) return 0;
        const used = new Set((await EmployeeDocumentModel.find({}, { files: 1 }).lean<EmployeeDocument[]>())
            .flatMap(d => d.files.map(f => f.path)));
        let removed = 0;
        const members = await fs.readdir(root).catch(() => [] as string[]);
        for (const dir of members) {
            const folder = path.join(root, dir);
            const names = await fs.readdir(folder).catch(() => [] as string[]);
            for (const name of names) {
                const reference = `${FOLDER}/${dir}/${name}`;
                if (used.has(reference)) continue;
                const stat = await fs.stat(path.join(folder, name)).catch(() => null);
                if (stat?.isFile() && now - stat.mtimeMs > ORPHAN_AFTER_MS) {
                    await fs.unlink(path.join(folder, name)).catch(() => {});
                    removed++;
                }
            }
            if ((await fs.readdir(folder).catch(() => ['x'])).length === 0) await fs.rmdir(folder).catch(() => {});
        }
        return removed;
    }
}

export default DocumentService;
