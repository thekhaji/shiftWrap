import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, canTickDuring, cleanTitle, dayLabel, shiftDay, shortLabel } from '../libs/utils/tasks';

// Seoul wall-clock stored as UTC, like the attendance records
const at = (s: string) => new Date(`${s}Z`);

test('a shift counts for the day it started, even after midnight', () => {
    assert.equal(dayLabel(shiftDay(at('2026-12-21T22:10:00'))), '2026-12-21');
    assert.equal(dayLabel(shiftDay(at('2026-12-22T00:05:00'))), '2026-12-22');
    assert.equal(shiftDay(at('2026-12-21T09:00:00')).getTime(), at('2026-12-21T00:00:00').getTime());
});

test('an open shift can tick until it is a forgotten check-out', () => {
    const shift = { checkIn: at('2026-12-21T22:00:00') };
    assert.equal(canTickDuring(shift, at('2026-12-22T03:00:00')), true);
    assert.equal(canTickDuring(shift, at('2026-12-22T17:59:00')), true);
    assert.equal(canTickDuring(shift, at('2026-12-22T18:00:00')), false);
});

test('a closed shift can still tick for 3 hours after check-out', () => {
    const shift = { checkIn: at('2026-12-21T09:00:00'), checkOut: at('2026-12-21T18:00:00') };
    assert.equal(canTickDuring(shift, at('2026-12-21T20:59:00')), true);
    assert.equal(canTickDuring(shift, at('2026-12-21T21:00:00')), false);
});

test('no shift, or one the bot closed itself, cannot tick', () => {
    assert.equal(canTickDuring(null, at('2026-12-21T10:00:00')), false);
    assert.equal(canTickDuring({ checkIn: at('2026-12-21T09:00:00'), checkOut: null }, at('2026-12-21T10:00:00')), false);
});

test('task names are one trimmed line of at most 80 characters', () => {
    assert.equal(cleanTitle('  Clean   the\nfryer '), 'Clean the fryer');
    assert.equal(cleanTitle('   '), null);
    assert.equal(cleanTitle(undefined), null);
    assert.equal(cleanTitle('x'.repeat(80)), 'x'.repeat(80));
    assert.equal(cleanTitle('x'.repeat(81)), null);
});

test('button labels are shortened', () => {
    assert.equal(shortLabel('short'), 'short');
    assert.equal(shortLabel('x'.repeat(50)).length, 40);
    assert.ok(shortLabel('x'.repeat(50)).endsWith('…'));
});

test('priority days step one calendar day at a time, across months and years', () => {
    const day = shiftDay(at('2026-12-30T10:00:00'));
    assert.equal(dayLabel(addDays(day, 1)), '2026-12-31');
    assert.equal(dayLabel(addDays(day, 2)), '2027-01-01');
    assert.equal(dayLabel(addDays(day, 13)), '2027-01-12');
});
