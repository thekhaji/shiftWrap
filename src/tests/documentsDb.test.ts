// Employees' papers against a real (throwaway, in-memory) MongoDB: storing and replacing files,
// who gets the reminders, each reminder once, and the clean-up of files an upload left behind.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server-core';

const uploads = path.join(os.tmpdir(), `shiftwrap-docs-test-${process.pid}`);
process.env.UPLOADS_DIR = uploads;

import MemberModel from '../schema/Member.model';
import BranchModel from '../schema/Branch.model';
import EmployeeDocumentModel from '../schema/EmployeeDocument.model';
import DocumentService from '../models/Document.service';
import { keepsDocuments, sendDocumentReminders } from '../controllers/document.controller';
import { ManagerRole, MemberStatus, MemberType } from '../libs/enums/member.enum';
import { Member } from '../libs/types/member';

const docs = new DocumentService();
const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

let mongo: MongoMemoryServer;
const sent: { chat: number; text: string; button?: string }[] = [];
const api = {
    sendMessage: async (chat: number, text: string, other?: any) => {
        sent.push({ chat, text, button: other?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data });
        return {};
    },
} as any;

let telegramIds = 5000;
async function member(extra: object = {}) {
    const m = await MemberModel.create({
        telegramId: telegramIds++, name: `Person ${telegramIds}`, phone: '010',
        type: MemberType.USER, status: MemberStatus.ACTIVE, language: 'en', ...extra,
    });
    return m.toObject() as unknown as Member;
}

before(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
    mongoose.set('autoIndex', false);
    await mongoose.connect(mongo.getUri());
    await Promise.all([MemberModel.createIndexes(), EmployeeDocumentModel.createIndexes()]);
});

after(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
    await fs.rm(uploads, { recursive: true, force: true });
});

test('a new upload replaces the old paper and deletes its files', async () => {
    const m = await member();
    const front = await docs.saveBytes(m._id, 'ID_CARD', 'front', JPEG, 'jpg');
    const back = await docs.saveBytes(m._id, 'ID_CARD', 'back', JPEG, 'jpg');
    await docs.replace(m._id, 'ID_CARD', [{ part: 'front', path: front, mime: 'image/jpeg' }, { part: 'back', path: back, mime: 'image/jpeg' }], day(2028, 1, 1));
    assert.ok(await docs.fileExists(front) && await docs.fileExists(back));

    const front2 = await docs.saveBytes(m._id, 'ID_CARD', 'front', JPEG, 'jpg');
    const back2 = await docs.saveBytes(m._id, 'ID_CARD', 'back', JPEG, 'jpg');
    const doc = await docs.replace(m._id, 'ID_CARD', [{ part: 'front', path: front2, mime: 'image/jpeg' }, { part: 'back', path: back2, mime: 'image/jpeg' }], day(2030, 6, 30));
    assert.deepEqual(doc.expiresAt, day(2030, 6, 30));
    assert.equal(await EmployeeDocumentModel.countDocuments({ memberId: m._id, kind: 'ID_CARD' }), 1);
    assert.ok(!(await docs.fileExists(front)) && !(await docs.fileExists(back)));   // the old ones are gone
    assert.ok(await docs.fileExists(front2) && await docs.fileExists(back2));
    assert.equal(docs.absolutePath('../../etc/passwd'), null);
});

test('employees, managers and drivers keep papers; bosses, admins and guest owners do not', async () => {
    const ours = await BranchModel.create({ name: 'Ours', lat: 1, lng: 1 });
    const guest = await BranchModel.create({ name: 'Guest', guest: true });
    assert.equal(await keepsDocuments(await member()), true);
    assert.equal(await keepsDocuments(await member({ type: MemberType.MANAGER, branchId: ours._id })), true);
    assert.equal(await keepsDocuments(await member({ type: MemberType.DRIVER })), true);
    assert.equal(await keepsDocuments(await member({ type: MemberType.MANAGER, branchId: guest._id })), false);
    assert.equal(await keepsDocuments(await member({ type: MemberType.BOSS })), false);
    assert.equal(await keepsDocuments(await member({ type: MemberType.ADMIN })), false);
    assert.equal(await keepsDocuments(await member({ status: MemberStatus.INACTIVE })), false);
});

test('the employee and their main manager are reminded once at 30 days, 7 days and on the day', async () => {
    await EmployeeDocumentModel.deleteMany({});
    const b = await BranchModel.create({ name: 'Seoul 9', lat: 1, lng: 1 });
    const employee = await member({ branchId: b._id });
    const manager = await member({ type: MemberType.MANAGER, managerRole: ManagerRole.MAIN, branchId: b._id });
    const assistant = await member({ type: MemberType.MANAGER, managerRole: ManagerRole.ASSISTANT, branchId: b._id });
    const file = await docs.saveBytes(employee._id, 'WORK_PERMIT', 'file', JPEG, 'jpg');
    const end = day(2027, 3, 1);
    await docs.replace(employee._id, 'WORK_PERMIT', [{ part: 'file', path: file, mime: 'image/jpeg' }], end);
    const on = (offset: number) => new Date(end.getTime() - offset * 86_400_000);
    const to = (who: Member) => sent.filter(s => s.chat === who.telegramId);

    sent.length = 0;
    assert.equal(await sendDocumentReminders(api, on(40)), 0);
    assert.equal(await sendDocumentReminders(api, on(30)), 1);
    assert.equal(await sendDocumentReminders(api, on(29)), 0);       // not twice
    assert.equal(to(employee).length, 1);
    assert.match(to(employee)[0].text, /01\.03\.2027.*30 days/);
    assert.equal(to(employee)[0].button, 'dc_u:WORK_PERMIT');       // straight to uploading the new one
    assert.equal(to(manager).length, 1);
    assert.equal(to(manager)[0].button, `dc_v:${employee._id}`);     // and the manager can open it
    assert.equal(to(assistant).length, 0);                           // assistants don't see papers

    assert.equal(await sendDocumentReminders(api, on(7)), 1);
    assert.equal(await sendDocumentReminders(api, on(0)), 1);
    assert.equal(await sendDocumentReminders(api, on(-3)), 0);
    assert.equal(to(employee).length, 3);
    assert.match(to(employee)[2].text, /expired/);

    // a new paper starts the reminders again
    const file2 = await docs.saveBytes(employee._id, 'WORK_PERMIT', 'file', JPEG, 'jpg');
    await docs.replace(employee._id, 'WORK_PERMIT', [{ part: 'file', path: file2, mime: 'image/jpeg' }], day(2028, 3, 1));
    assert.equal((await docs.get(employee._id, 'WORK_PERMIT'))!.remindedDays, undefined);
});

test("a driver's or a branch without a main manager's reminders go to the bosses and admins", async () => {
    await EmployeeDocumentModel.deleteMany({});
    await MemberModel.deleteMany({ type: { $in: [MemberType.BOSS, MemberType.ADMIN] } });
    const boss = await member({ type: MemberType.BOSS });
    const driver = await member({ type: MemberType.DRIVER });
    const file = await docs.saveBytes(driver._id, 'HEALTH', 'file', JPEG, 'jpg');
    await docs.replace(driver._id, 'HEALTH', [{ part: 'file', path: file, mime: 'image/jpeg' }], day(2027, 3, 1));
    sent.length = 0;
    assert.equal(await sendDocumentReminders(api, day(2027, 2, 25)), 1);
    assert.equal(sent.filter(s => s.chat === driver.telegramId).length, 1);
    assert.equal(sent.filter(s => s.chat === boss.telegramId).length, 1);
});

test('files an upload left behind are deleted after a day; stored papers are kept', async () => {
    const m = await member();
    const kept = await docs.saveBytes(m._id, 'HEALTH', 'file', JPEG, 'jpg');
    await docs.replace(m._id, 'HEALTH', [{ part: 'file', path: kept, mime: 'image/jpeg' }], day(2028, 1, 1));
    const leftover = await docs.saveBytes(m._id, 'ID_CARD', 'front', JPEG, 'jpg');
    assert.equal(await docs.deleteOrphans(Date.now()), 0);                       // too new: maybe still uploading
    assert.ok(await docs.deleteOrphans(Date.now() + 2 * 86_400_000) >= 1);
    assert.ok(!(await docs.fileExists(leftover)));
    assert.ok(await docs.fileExists(kept));
});

test('only papers whose reminders have started are looked at', async () => {
    await EmployeeDocumentModel.deleteMany({});
    const m = await member();
    await EmployeeDocumentModel.create({ memberId: m._id, kind: 'HEALTH', files: [{ part: 'file', path: 'documents/x/a.jpg', mime: 'image/jpeg' }], expiresAt: day(2027, 6, 1) });
    await EmployeeDocumentModel.create({ memberId: m._id, kind: 'WORK_PERMIT', files: [{ part: 'file', path: 'documents/x/b.jpg', mime: 'image/jpeg' }], expiresAt: day(2027, 2, 1) });
    const ending = await docs.endingBy(day(2027, 1, 10));
    assert.deepEqual(ending.map(d => d.kind), ['WORK_PERMIT']);
    assert.ok(new Types.ObjectId(ending[0].memberId).equals(m._id));
});
