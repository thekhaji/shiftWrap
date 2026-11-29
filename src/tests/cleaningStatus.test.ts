import test from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { cleaningStatusView } from '../views/cleaningStatus.views';

const weekStart = new Date(Date.UTC(2026, 10, 23));   // Monday 23.11
const branch = (name: string) => ({ _id: new Types.ObjectId(), name }) as any;

test('the weekly status only says, for each branch and deck, whether it was sent', () => {
    const rows = [
        { branch: branch('Seoul 1'), hasPhotos: { OTHERS: true, OFFICE: true, HOME: false }, sent: { OTHERS: true, OFFICE: false, HOME: false } },
        { branch: branch('Seoul 2'), hasPhotos: { OTHERS: true, OFFICE: true, HOME: true }, sent: { OTHERS: false, OFFICE: true, HOME: true } },
    ];
    const { text } = cleaningStatusView('en', weekStart, 0, rows);
    assert.match(text, /Week 23\.11 – 29\.11/);
    assert.match(text, /Seoul 1\n🧹 Hall \+ Kitchen \+ Prep: ✅ sent\n🗄 Office: ❌ not sent\n🏠 Home: ➖ no photos/);
    assert.match(text, /Seoul 2\n🧹 Hall \+ Kitchen \+ Prep: ❌ not sent\n🗄 Office: ✅ sent\n🏠 Home: ✅ sent/);
    assert.ok(!/pairs|Aylin|Jiho/.test(text), 'no names or pair counts');
});

test('the week buttons: no next week on the current week', () => {
    const current = cleaningStatusView('en', weekStart, 0, []);
    const older = cleaningStatusView('en', weekStart, 3, []);
    assert.equal(current.keyboard.inline_keyboard.flat().length, 1);   // only "previous week"
    assert.equal(older.keyboard.inline_keyboard.flat().length, 2);
});
