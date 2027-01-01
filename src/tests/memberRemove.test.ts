// Removing someone from the bot: who may do it, what it changes, and joining again.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import MemberModel from '../schema/Member.model';
import MemberService from '../models/Member.service';
import { canRemoveMember } from '../libs/utils/permission';
import { ManagerRole, MemberStatus, MemberType } from '../libs/enums/member.enum';
import { Member } from '../libs/types/member';

const branchA = new Types.ObjectId();
const branchB = new Types.ObjectId();
const person = (type: MemberType, branchId?: Types.ObjectId, managerRole?: ManagerRole) =>
    ({ _id: new Types.ObjectId(), type, branchId, managerRole, status: MemberStatus.ACTIVE } as unknown as Member);

test('the admin and the main manager of the branch may remove people; nobody else', () => {
    const admin = person(MemberType.ADMIN);
    const boss = person(MemberType.BOSS);
    const main = person(MemberType.MANAGER, branchA, ManagerRole.MAIN);
    const oldMain = person(MemberType.MANAGER, branchA);                 // no role: counts as main
    const assistant = person(MemberType.MANAGER, branchA, ManagerRole.ASSISTANT);
    const worker = person(MemberType.USER, branchA);
    const otherWorker = person(MemberType.USER, branchB);

    assert.equal(canRemoveMember(admin, worker), true);
    assert.equal(canRemoveMember(admin, main), true);                    // the admin may remove a manager too
    assert.equal(canRemoveMember(main, worker), true);
    assert.equal(canRemoveMember(oldMain, worker), true);
    assert.equal(canRemoveMember(main, assistant), true);
    assert.equal(canRemoveMember(main, otherWorker), false);             // not their branch
    assert.equal(canRemoveMember(main, oldMain), false);                 // not another main manager
    assert.equal(canRemoveMember(main, main), false);                    // not themselves
    assert.equal(canRemoveMember(assistant, worker), false);             // assistants can't
    assert.equal(canRemoveMember(boss, worker), false);                  // only the admin, of the top
    assert.equal(canRemoveMember(worker, otherWorker), false);
    assert.equal(canRemoveMember(admin, boss), false);
    assert.equal(canRemoveMember(admin, person(MemberType.ADMIN)), false);
    assert.equal(canRemoveMember(admin, person(MemberType.DRIVER)), false);
});

let mongo: MongoMemoryServer;
const members = new MemberService();

before(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
    mongoose.set('autoIndex', false);
    await mongoose.connect(mongo.getUri());
    await MemberModel.createIndexes();
});

after(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
});

test('a removed person loses branch, role and tablet code, and can join again with /start', async () => {
    const m = await MemberModel.create({
        telegramId: 777, name: 'Dilnoza', phone: '010', type: MemberType.MANAGER, managerRole: ManagerRole.ASSISTANT,
        status: MemberStatus.ACTIVE, branchId: branchA, kioskCode: '4821', panel: 'MANAGER', hourlyRate: 11000,
    });
    const removed = await members.removeEmployee(m._id);
    assert.ok(removed);
    assert.equal(removed.type, MemberType.USER);
    assert.equal(removed.status, MemberStatus.INACTIVE);
    assert.equal(removed.branchId, undefined);
    assert.equal(removed.managerRole, undefined);
    assert.equal(removed.kioskCode, undefined);
    assert.equal(removed.hourlyRate, 11000);                              // pay details stay for the history
    assert.equal(await members.removeEmployee(m._id), null);              // a second tap does nothing

    const back = await members.rejoin(777);
    assert.equal(back?.status, MemberStatus.PENDING);                     // waits for a manager to confirm again
    assert.equal(await members.rejoin(777), null);
});

test('bosses, admins and drivers are never removed this way', async () => {
    for (const [i, type] of [MemberType.BOSS, MemberType.ADMIN, MemberType.DRIVER].entries()) {
        const m = await MemberModel.create({ telegramId: 900 + i, name: 'X', phone: '010', type, status: MemberStatus.ACTIVE });
        assert.equal(await members.removeEmployee(m._id), null, type);
    }
});
