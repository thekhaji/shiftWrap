import test from 'node:test';
import assert from 'node:assert/strict';
import { isJpeg, phoneCheckInAllowed } from '../models/Kiosk.service';
import { lockedOut, noteWrongCode } from '../kiosk/server';
import { kioskGonePage, kioskPage } from '../kiosk/page';
import { LANGUAGES, t } from '../libs/i18n';
import { uz } from '../libs/i18n/uz';

const at = (h: number) => new Date(Date.UTC(2026, 11, 24, h, 0));

test('the phone works until the branch gets a tablet, then only with a manager\'s permission for the day', () => {
    assert.equal(phoneCheckInAllowed({}, null, at(9)), true);                            // no branch found: the check-in says why
    assert.equal(phoneCheckInAllowed({}, {}, at(9)), true);                              // no tablet yet
    assert.equal(phoneCheckInAllowed({}, { kioskToken: 'x' }, at(9)), false);            // tablet: not on the phone
    const allowed = { phoneCheckInUntil: new Date(Date.UTC(2026, 11, 25)) };             // allowed until midnight
    assert.equal(phoneCheckInAllowed(allowed, { kioskToken: 'x' }, at(23)), true);
    assert.equal(phoneCheckInAllowed(allowed, { kioskToken: 'x' }, new Date(Date.UTC(2026, 11, 25, 0, 0))), false);
});

test('only a JPEG is stored as a photo', () => {
    assert.equal(isJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), true);
    assert.equal(isJpeg(Buffer.from('<svg></svg>')), false);
    assert.equal(isJpeg(Buffer.alloc(0)), false);
});

test('five wrong codes lock the tablet for the rest of the minute', () => {
    const token = 'a'.repeat(32);
    const start = 1_000_000;
    for (let i = 0; i < 4; i++) noteWrongCode(token, start + i);
    assert.equal(lockedOut(token, start + 10), false);
    noteWrongCode(token, start + 20);
    assert.equal(lockedOut(token, start + 30), true);
    assert.equal(lockedOut(token, start + 60_001), false);   // a minute later it works again
});

test('the tablet page has every text in every language', () => {
    const keys = Object.keys(uz).filter(k => k.startsWith('kiosk.') || k.startsWith('ki.'));
    assert.ok(keys.length > 20);
    for (const lang of LANGUAGES) for (const k of keys) assert.ok(t(lang, k as any).trim().length > 0, `${lang} ${k}`);
});

test('a branch name cannot break out of the page script', () => {
    const html = kioskPage({ branch: '</script><script>alert(1)</script>', base: '/k/x', texts: { uz: {} }, langs: [] });
    assert.equal(html.match(/<\/script>/g)?.length, 1);   // only the page's own closing tag
    assert.doesNotMatch(kioskGonePage('<b>x</b>'), /<b>/);
});

test('the page script is valid JavaScript', async () => {
    const html = kioskPage({ branch: 'Itaewon', base: '/k/x', texts: { uz: { 'kiosk.hello': 'Salom, {name}!' } }, langs: [{ code: 'uz', name: 'UZ' }] });
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
    assert.doesNotThrow(() => new Function(script));
});

test('a tablet is forgotten once its minute is over', async () => {
    const { trackedTablets } = await import('../kiosk/server');
    const token = 'b'.repeat(32);
    noteWrongCode(token, 5_000_000);
    const tracked = trackedTablets();
    assert.equal(lockedOut(token, 5_000_000 + 60_001), false);
    assert.equal(trackedTablets(), tracked - 1);
});

test('photos are kept for 3 calendar months', async () => {
    const { photoCutoff } = await import('../models/Kiosk.service');
    const iso = (d: Date) => d.toISOString().slice(0, 16);
    assert.equal(iso(photoCutoff(new Date(Date.UTC(2026, 11, 24, 12, 30)))), '2026-09-24T12:30');
    assert.equal(iso(photoCutoff(new Date(Date.UTC(2027, 1, 10)))), '2026-11-10T00:00');   // over the new year
    assert.equal(iso(photoCutoff(new Date(Date.UTC(2027, 4, 31)))), '2027-02-28T00:00');   // 31 May -> last day of February
});
