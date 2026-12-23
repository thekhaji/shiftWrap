import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import {
    buildExpressSubmitFile, buildReceivedChanges, expressSubmitMonth, isReminderDay, readExpressSubmitFile, submissionIsCurrent, submitMeta,
} from '../libs/utils/expressSubmit';
import { buildExpressReceipt } from '../libs/utils/expressReport';
import { LANGUAGES, t } from '../libs/i18n';

const day = (y: number, m: number, d: number, h = 12) => new Date(Date.UTC(y, m - 1, d, h));

test('a month can be submitted only once it is over: from the 1st to the 10th of the next month', () => {
    assert.equal(expressSubmitMonth(day(2026, 12, 31)), null);                       // the month is not over yet
    assert.deepEqual(expressSubmitMonth(day(2027, 1, 1, 0)), { year: 2026, month: 12 });  // over the new year
    assert.deepEqual(expressSubmitMonth(day(2027, 1, 10, 23)), { year: 2026, month: 12 });
    assert.equal(expressSubmitMonth(day(2027, 1, 11, 0)), null);                     // closed
    assert.deepEqual(expressSubmitMonth(day(2027, 3, 5)), { year: 2027, month: 2 });
});

test('reminders run from the 7th to the 10th only', () => {
    assert.deepEqual([4, 5, 6, 7, 8, 9, 10, 11].map(d => isReminderDay(day(2027, 1, d))), [false, true, true, true, true, true, true, false]);
});

function order(receivedAt: Date) {
    const a = new Types.ObjectId(), b = new Types.ObjectId();
    return {
        _id: new Types.ObjectId(), orderBranchId: new Types.ObjectId(), supplierBranchId: new Types.ObjectId(), status: 'RECEIVED',
        items: [{ productId: a, name: 'Lavash', price: 1000, qty: 10 }, { productId: b, name: 'Ayran', price: 2000, qty: 5 }],
        receivedItems: [{ productId: a, qty: 10 }, { productId: b, qty: 0 }], receivedAt,
    } as any;
}

test('the manager fixes a number in the file and only that change is found', async () => {
    const o = order(day(2026, 12, 5));
    const branchId = new Types.ObjectId().toString();
    const file = await buildExpressSubmitFile({ branch: 'Itaewon', branchId, year: 2026, month: 12, orders: [o], supplierNames: new Map() });

    // the manager opens it and writes 4 Ayran instead of 0
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as any);
    const sheet = wb.worksheets[0];
    sheet.eachRow(row => { if (row.getCell(3).value === 'Ayran') row.getCell(5).value = 4; });
    const edited = Buffer.from(await wb.xlsx.writeBuffer());

    const parsed = await readExpressSubmitFile(edited, submitMeta(branchId, 2026, 12));
    assert.ok('rows' in parsed);
    const result = buildReceivedChanges(parsed.rows, [o]);
    assert.ok('changes' in result);
    assert.equal(result.changes.length, 1);
    assert.deepEqual({ name: result.changes[0].name, from: result.changes[0].from, to: result.changes[0].to }, { name: 'Ayran', from: 0, to: 4 });

    // a file of another branch or month is refused
    assert.deepEqual(await readExpressSubmitFile(edited, submitMeta(branchId, 2026, 11)), { error: 'wrongFile' });
});

test('a wrong number or a row that is not in the month is reported with its row', () => {
    const o = order(day(2026, 12, 5));
    const [lavash] = o.items;
    const rows = [
        { row: 5, orderId: o._id.toString(), productId: lavash.productId.toString(), qty: 'bad' as const },
        { row: 6, orderId: new Types.ObjectId().toString(), productId: lavash.productId.toString(), qty: 1 },
    ];
    const result = buildReceivedChanges(rows, [o]);
    assert.deepEqual(result, { errors: [{ key: 'xsub.err.badQty', row: 5 }, { key: 'xsub.err.unknownRow', row: 6 }] });
});

test('a delivery after the submission means it has to be submitted again', () => {
    const submittedAt = day(2026, 12, 30);
    assert.equal(submissionIsCurrent(submittedAt, [order(day(2026, 12, 29))]), true);
    assert.equal(submissionIsCurrent(submittedAt, [order(day(2026, 12, 31))]), false);
    assert.equal(submissionIsCurrent(undefined, []), false);
});

test('the boss receipt says whether the manager confirmed it', async () => {
    const { buffer } = await buildExpressReceipt({
        express: 'Taksim', year: 2026, month: 12,
        branches: [{ name: 'Itaewon', orders: [order(day(2026, 12, 5))], confirmation: 'Confirmed by Jasur on 2027-01-03' }],
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    assert.equal(wb.worksheets[0].getCell('B4').value, 'Confirmed by Jasur on 2027-01-03');
});

test('every language fills in the submission messages', () => {
    for (const lang of LANGUAGES) {
        assert.doesNotMatch(t(lang, 'xsub.remind', { month: 'Dec 2026', button: 'x', n: 3, day: 10 }), /\{\w+\}/, lang);
        assert.doesNotMatch(t(lang, 'xr.conf.ok', { name: 'Jasur', date: '2027-01-03' }), /\{\w+\}/, lang);
    }
});
