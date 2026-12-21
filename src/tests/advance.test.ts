import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPendingRepayment, MAX_ADVANCE, paidOf, parseAmount, remainingOf, seoulDate } from '../libs/utils/advanceMath';
import { LANGUAGES, t } from '../libs/i18n';

test('an amount may be written with spaces, commas or dots between thousands', () => {
    assert.equal(parseAmount('300000'), 300000);
    assert.equal(parseAmount(' 300,000 '), 300000);
    assert.equal(parseAmount('300 000'), 300000);
    assert.equal(parseAmount('1.500.000'), 1500000);
});

test('anything that is not a positive whole amount is refused', () => {
    for (const bad of ['', 'abc', '0', '-5000', '12a', '3e5', String(MAX_ADVANCE + 1)]) assert.equal(parseAmount(bad), null, bad);
});

test('only repayments the boss accepted reduce what is owed', () => {
    const advance = {
        amount: 300000,
        repayments: [
            { amount: 100000, status: 'ACCEPTED' },
            { amount: 50000, status: 'REJECTED' },
            { amount: 80000, status: 'PENDING' },
        ],
    };
    assert.equal(paidOf(advance.repayments), 100000);
    assert.equal(remainingOf(advance), 200000);
    assert.equal(hasPendingRepayment(advance.repayments), true);
});

test('partial payments that add up to the amount leave nothing owed', () => {
    const advance = { amount: 300000, repayments: [{ amount: 120000, status: 'ACCEPTED' }, { amount: 180000, status: 'ACCEPTED' }] };
    assert.equal(remainingOf(advance), 0);
    assert.equal(hasPendingRepayment(advance.repayments), false);
});

test('dates are shown in Seoul time', () => {
    assert.equal(seoulDate(new Date('2026-12-21T16:00:00Z')), '2026-12-22');   // 01:00 in Seoul
});

test('every language fills in the advance messages', () => {
    for (const lang of LANGUAGES) {
        const text = t(lang, 'adv.bossPayAsk', { name: 'Ali', amount: '100,000', total: '300,000', left: '200,000' });
        assert.doesNotMatch(text, /\{\w+\}/, lang);
        assert.ok(t(lang, 'menu.advances').length > 0);
    }
});

test('the lender sees who has paid nothing yet and who still owes a part', async () => {
    const { Types } = await import('mongoose');
    const { advanceListView } = await import('../views/advance.views');
    const boss = new Types.ObjectId(), ali = new Types.ObjectId(), vali = new Types.ObjectId();
    const base = { bossId: boss, requestedBy: new Types.ObjectId(), branchId: new Types.ObjectId(), status: 'ACTIVE', createdAt: new Date('2026-12-12T03:00:00Z') };
    const lent = [
        { ...base, _id: new Types.ObjectId(), memberId: ali, amount: 300000, repayments: [{ amount: 50000, status: 'REJECTED' }] },
        { ...base, _id: new Types.ObjectId(), memberId: vali, amount: 300000, repayments: [{ amount: 100000, status: 'ACCEPTED' }] },
    ] as any;
    const names = new Map([[ali.toString(), 'Ali'], [vali.toString(), 'Vali']]);
    const { text } = advanceListView('en', [], lent, names);
    assert.match(text, /Owed to you: 500,000 won, from 2 people/);
    assert.match(text, /Not paid anything yet \(1\):\n• Ali: 300,000 won, since 2026-12-12/);
    assert.match(text, /Paid only a part \(1\):\n• Vali: paid 100,000 of 300,000 won, 200,000 won left/);
});
