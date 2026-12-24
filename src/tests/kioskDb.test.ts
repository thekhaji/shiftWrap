// The branch tablet against a real (throwaway, in-memory) MongoDB: codes, links, check-in and check-out
// through the tablet's web addresses, photos, and their clean-up after 3 months.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server-core';

const uploads = path.join(os.tmpdir(), `shiftwrap-kiosk-test-${process.pid}`);
process.env.UPLOADS_DIR = uploads;
process.env.KIOSK_PORT = String(40000 + (process.pid % 20000));

import MemberModel from '../schema/Member.model';
import BranchModel from '../schema/Branch.model';
import AttendanceModel from '../schema/Attendance.model';
import KioskService from '../models/Kiosk.service';
import AttendanceService from '../models/Attendance.service';
import { startKioskServer } from '../kiosk/server';
import { MemberStatus, MemberType } from '../libs/enums/member.enum';
import { Message } from '../libs/Errors';
import { Member } from '../libs/types/member';
import { Branch } from '../libs/types/branch';

const kiosk = new KioskService();
const attendance = new AttendanceService();
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 0xff, 0xd9]);

let mongo: MongoMemoryServer;
let server: http.Server;
let base = '';
const sent: { chat: number; text: string }[] = [];

let telegramIds = 1000;
async function member(branchId: Types.ObjectId, extra: object = {}) {
    const m = await MemberModel.create({
        telegramId: telegramIds++, name: `Person ${telegramIds}`, phone: '010', branchId,
        type: MemberType.USER, status: MemberStatus.ACTIVE, hourlyRate: 10000, language: 'en', ...extra,
    });
    return m.toObject() as unknown as Member;
}
let branchCount = 0;
async function branch(extra: object = {}) {
    return (await BranchModel.create({ name: `Branch ${++branchCount}`, lat: 37.5, lng: 127, ...extra })).toObject();
}

async function post(url: string, body: object): Promise<{ status: number; data: any }> {
    const res = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
}

before(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
    // indexes made by hand: MongoDB refuses the attendance index's "$exists: false" filter (as in production)
    mongoose.set('autoIndex', false);
    await mongoose.connect(mongo.getUri());
    await Promise.all([MemberModel.createIndexes(), BranchModel.createIndexes()]);   // codes and links must be unique
    const api = { sendMessage: async (chat: number, text: string) => { sent.push({ chat, text }); return {}; } } as any;
    server = startKioskServer(api);
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    server?.close();
    await mongoose.disconnect();
    await mongo?.stop();
    await fs.rm(uploads, { recursive: true, force: true });
});

test('everyone gets their own 4-digit code, kept until a manager gives a new one', async () => {
    const b = await branch();
    const a = await member(b._id);
    const c = await member(b._id);
    const codeA = await kiosk.ensureCode(a);
    assert.match(codeA, /^\d{4}$/);
    assert.equal(await kiosk.ensureCode((await MemberModel.findById(a._id).lean<Member>())!), codeA);   // the same code again
    const codeC = await kiosk.ensureCode(c);
    assert.notEqual(codeA, codeC);

    assert.equal((await kiosk.memberByCode(codeA))?._id.toString(), a._id.toString());
    const fresh = await kiosk.resetCode(a._id);
    assert.notEqual(fresh, codeA);
    assert.equal(await kiosk.memberByCode(codeA), null);   // the old one stopped working
    assert.equal((await kiosk.memberByCode(fresh))?._id.toString(), a._id.toString());
});

test('a code does not work for someone inactive, a driver, or a guest restaurant\'s owner', async () => {
    const b = await branch();
    const guest = await BranchModel.create({ name: 'Guest place', guest: true });
    for (const extra of [{ status: MemberStatus.INACTIVE }, { type: MemberType.DRIVER }]) {
        const m = await member(b._id, extra);
        assert.equal(await kiosk.memberByCode(await kiosk.ensureCode(m)), null);
    }
    const owner = await member(guest._id, { type: MemberType.MANAGER });
    assert.equal(await kiosk.memberByCode(await kiosk.ensureCode(owner)), null);
});

test('a new link replaces the old one', async () => {
    const b = await branch();
    const first = await kiosk.newToken(b._id);
    assert.equal((await kiosk.branchByToken(first))?.name, b.name);
    const second = await kiosk.newToken(b._id);
    assert.equal(await kiosk.branchByToken(first), null);
    assert.equal((await kiosk.branchByToken(second))?.name, b.name);
});

test('check in and out on the tablet, with a photo each time', async () => {
    const b = await branch();
    const token = await kiosk.newToken(b._id);
    const m = await member(b._id);
    const code = await kiosk.ensureCode(m);
    const photo = JPEG.toString('base64');

    // the page
    const page = await fetch(`${base}/k/${token}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(b.name));
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');

    let r = await post(`/k/${token}/who`, { code });
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.name, r.data.open], [m.name, false]);

    r = await post(`/k/${token}/punch`, { code, action: 'out', photo });   // not checked in: Check out can't be pressed
    assert.equal(r.data.error, 'changed');

    r = await post(`/k/${token}/punch`, { code, action: 'in', photo, lang: 'tr' });
    assert.equal(r.status, 200);
    assert.equal(r.data.action, 'in');
    let shift = await AttendanceModel.findOne({ memberId: m._id }).lean();
    assert.ok(shift?.checkInPhoto && await kiosk.photoExists(shift.checkInPhoto));
    assert.equal(shift.branchId.toString(), b._id.toString());   // recorded at the tablet's branch
    assert.ok(sent.some(s => s.chat === m.telegramId && s.text.includes(b.name)));   // told in the bot

    r = await post(`/k/${token}/who`, { code });
    assert.equal(r.data.open, true);
    r = await post(`/k/${token}/punch`, { code, action: 'in', photo });   // a second check-in
    assert.equal(r.data.error, 'changed');

    r = await post(`/k/${token}/punch`, { code, action: 'out', photo });
    assert.equal(r.status, 200);
    shift = await AttendanceModel.findOne({ memberId: m._id }).lean();
    assert.ok(shift?.checkOut && shift.checkOutPhoto && await kiosk.photoExists(shift.checkOutPhoto));
    assert.equal(await AttendanceModel.countDocuments({ memberId: m._id }), 1);
});

test('the tablet refuses what it should', async () => {
    const b = await branch();
    const token = await kiosk.newToken(b._id);
    const m = await member(b._id, { hourlyRate: undefined });
    const code = await kiosk.ensureCode(m);

    // no hourly rate: refused in the language chosen on the tablet, and the photo is not kept
    let r = await post(`/k/${token}/punch`, { code, action: 'in', photo: JPEG.toString('base64'), lang: 'tr' });
    assert.equal(r.status, 400);
    assert.ok(r.data.message && r.data.message !== 'Something went wrong');
    assert.equal(await AttendanceModel.countDocuments({ memberId: m._id }), 0);

    // not a JPEG
    const ok = await member(b._id);
    r = await post(`/k/${token}/punch`, { code: await kiosk.ensureCode(ok), action: 'in', photo: Buffer.from('<svg/>').toString('base64') });
    assert.equal(r.data.error, 'bad');

    // an old link
    await kiosk.newToken(b._id);
    r = await post(`/k/${token}/who`, { code });
    assert.equal(r.status, 410);
    assert.equal((await fetch(`${base}/k/${token}`)).status, 404);
});

test('five wrong codes lock the tablet', async () => {
    const b = await branch();
    const token = await kiosk.newToken(b._id);
    const codes = new Set((await MemberModel.find({ kioskCode: { $exists: true } }).lean()).map(m => m.kioskCode));
    const wrong = ['0000', '0001', '0002', '0003', '0004', '0005'].filter(c => !codes.has(c));
    const answers = [];
    for (const code of wrong.slice(0, 5)) answers.push((await post(`/k/${token}/who`, { code })).data.error);
    assert.deepEqual(answers, ['wrongCode', 'wrongCode', 'wrongCode', 'wrongCode', 'tooMany']);
    const m = await member(b._id);
    assert.equal((await post(`/k/${token}/who`, { code: await kiosk.ensureCode(m) })).data.error, 'tooMany');   // even a right one
});

test('a manager sees only the photos taken at their branch', async () => {
    const home = await branch();
    const other = await branch();
    const m = await member(home._id);
    const at = (d: number) => new Date(Date.UTC(2026, 11, d, 9));
    await AttendanceModel.create([
        { memberId: m._id, branchId: home._id, checkIn: at(1), checkOut: at(1), hourlyRate: 1, checkInPhoto: 'attendance/x/1.jpg' },
        { memberId: m._id, branchId: other._id, checkIn: at(2), checkOut: at(2), hourlyRate: 1, checkInPhoto: 'attendance/x/2.jpg' },
        { memberId: m._id, branchId: home._id, checkIn: at(3), checkOut: at(3), hourlyRate: 1 },   // no photo
    ]);
    assert.equal((await attendance.getShiftsWithPhotos(m._id, 10)).length, 2);
    const mine = await attendance.getShiftsWithPhotos(m._id, 10, home._id);
    assert.deepEqual(mine.map(s => s.checkIn.getUTCDate()), [1]);
});

test('photos older than 3 months are deleted, newer ones kept', async () => {
    const b = await branch();
    const m = await member(b._id);
    const now = new Date(Date.UTC(2026, 11, 24, 12));
    const oldRef = await kiosk.savePhoto(m._id, 'in', JPEG);
    const newRef = await kiosk.savePhoto(m._id, 'in', JPEG);
    const old = await AttendanceModel.create({ memberId: m._id, branchId: b._id, checkIn: new Date(Date.UTC(2026, 8, 20)), checkOut: new Date(Date.UTC(2026, 8, 20, 8)), hourlyRate: 1, checkInPhoto: oldRef });
    const recent = await AttendanceModel.create({ memberId: m._id, branchId: b._id, checkIn: new Date(Date.UTC(2026, 8, 25)), checkOut: new Date(Date.UTC(2026, 8, 25, 8)), hourlyRate: 1, checkInPhoto: newRef });

    assert.ok(await kiosk.deleteOldPhotos(now) >= 1);
    assert.equal((await AttendanceModel.findById(old._id).lean())?.checkInPhoto, undefined);
    assert.equal(await kiosk.photoExists(oldRef), false);
    assert.equal((await AttendanceModel.findById(recent._id).lean())?.checkInPhoto, newRef);   // 24 Sep is within 3 months
    assert.equal(await kiosk.photoExists(newRef), true);
    assert.equal(await kiosk.deleteOldPhotos(now), 0);   // nothing left to do
});

test('check-in and check-out still refuse a second time', async () => {
    const b = await branch();
    const m = await member(b._id);
    await attendance.checkInMember(m, b._id);
    await assert.rejects(attendance.checkInMember(m, b._id), (e: any) => e.message === Message.ALREADY_CHECKED_IN);
    await attendance.checkOutMember(m._id);
    await assert.rejects(attendance.checkOutMember(m._id), (e: any) => e.message === Message.NO_OPEN_SHIFT);
});

test('someone from another branch checks in on this tablet, and the shift counts for this branch', async () => {
    const home = await branch();
    const visited = await branch();
    const token = await kiosk.newToken(visited._id);
    const visitor = await member(home._id);
    const code = await kiosk.ensureCode(visitor);
    const r = await post(`/k/${token}/punch`, { code, action: 'in', photo: JPEG.toString('base64') });
    assert.equal(r.status, 200);
    const shift = await AttendanceModel.findOne({ memberId: visitor._id }).lean();
    assert.equal(shift?.branchId.toString(), visited._id.toString());
});

test('the phone is allowed for everyone at a branch until midnight, and can be stopped', async () => {
    const { phoneCheckInAllowed } = await import('../models/Kiosk.service');
    const b = await branch();
    await kiosk.newToken(b._id);
    const now = new Date();
    const read = async () => (await BranchModel.findById(b._id).lean<Branch>())!;
    assert.equal(phoneCheckInAllowed(await read(), now), false);
    await kiosk.allowPhoneToday(b._id);
    assert.equal(phoneCheckInAllowed(await read(), now), true);
    await kiosk.stopPhone(b._id);
    assert.equal(phoneCheckInAllowed(await read(), now), false);
});
