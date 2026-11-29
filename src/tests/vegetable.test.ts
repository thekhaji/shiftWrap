import test from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { LANGUAGES, monthNames, t } from '../libs/i18n';
import { vegetableOrderView } from '../views/order.views';
import { ProductCategory } from '../libs/enums/product.enum';
import { OrderStatus } from '../libs/enums/order.enum';

const lettuce = new Types.ObjectId();
const onion = new Types.ObjectId();
const product = (id: Types.ObjectId, name: string, driverName?: string) =>
    ({ _id: id, name, driverName, category: ProductCategory.VEGETABLE, isActive: true }) as any;
const order = {
    _id: new Types.ObjectId(), branchId: new Types.ObjectId(), requestedBy: new Types.ObjectId(), status: OrderStatus.ORDER, vegetable: true,
    items: [{ productId: lettuce, name: 'Lettuce', qty: 3 }, { productId: onion, name: 'Onion', qty: 10 }],
} as any;

test('the driver reads the driver name of each vegetable, the manager name when there is none', () => {
    const { text } = vegetableOrderView('ko', 'Seoul 1', 'Jiho', order, [product(lettuce, 'Lettuce', '상추'), product(onion, 'Onion')]);
    assert.match(text, /1\. 상추 × 3/);
    assert.match(text, /2\. Onion × 10/);
    assert.ok(!text.includes('Lettuce'));
});

test('the vegetable order shows no prices', () => {
    for (const lang of LANGUAGES) {
        const { text } = vegetableOrderView(lang, 'Seoul 1', 'Jiho', order, [product(lettuce, 'Lettuce'), product(onion, 'Onion')]);
        assert.ok(!/won|원|₩/.test(text), `${lang} mentions a price`);
    }
});

test('Korean is a full language', () => {
    assert.ok((LANGUAGES as readonly string[]).includes('ko'));
    assert.equal(monthNames('ko').length, 12);
    assert.equal(t('ko', 'weekdays').split(',').length, 7);
    assert.equal(t('ko', 'common.welcome', { name: '지호' }), '지호님, 환영합니다! 👋\n원하는 작업을 선택해 주세요:');
});

test('vegetables added later are appended to the same driver message, under the driver names', () => {
    const withAdditions = {
        ...order,
        additions: [{ _id: new Types.ObjectId(), at: new Date(Date.UTC(2026, 10, 29, 5, 35)), byName: 'Aylin', items: [{ productId: onion, name: 'Onion', qty: 5 }] }],
    };
    const { text } = vegetableOrderView('ko', 'Seoul 1', 'Jiho', withAdditions, [product(lettuce, 'Lettuce', '상추'), product(onion, 'Onion', '양파')]);
    assert.match(text, /1\. 상추 × 3/);                  // the original order is still there
    assert.match(text, /➕ 14:35에 Aylin님이 추가:/);      // 05:35 UTC is 14:35 in Seoul
    assert.match(text, /1\. 양파 × 5/);
});

test('a day starts at midnight Seoul time', async () => {
    const { startOfSeoulDay, seoulClock } = await import('../libs/utils/time');
    const start = startOfSeoulDay();
    assert.equal(seoulClock(start), '00:00');
    assert.ok(Date.now() - start.getTime() < 24 * 3600e3 && start.getTime() <= Date.now());
});

// Seoul wall-clock time, as the bot keeps it: UTC fields hold the Seoul clock
const seoul = (day: number, h: number, m: number) => new Date(Date.UTC(2026, 10, day, h, m));

test('an order placed until 00:00 is delivered the next morning, one placed after that the morning after', async () => {
    const { vegetableDeliveryDate } = await import('../libs/utils/time');
    assert.equal(vegetableDeliveryDate(seoul(30, 9, 0)).getTime(), Date.UTC(2026, 11, 1));      // daytime: tomorrow morning
    assert.equal(vegetableDeliveryDate(seoul(30, 22, 30)).getTime(), Date.UTC(2026, 11, 1));    // the evening reminder is about tomorrow
    assert.equal(vegetableDeliveryDate(seoul(30, 23, 59)).getTime(), Date.UTC(2026, 11, 1));    // the last minute still counts
    assert.equal(vegetableDeliveryDate(seoul(31, 0, 0)).getTime(), Date.UTC(2026, 11, 1));      // 00:00 still counts: the same morning
    assert.equal(vegetableDeliveryDate(seoul(31, 0, 1)).getTime(), Date.UTC(2026, 11, 2));      // the driver is at the market: the morning after
});

test('the reminder runs from 22:30 until midnight', async () => {
    const { inVegetableReminderWindow } = await import('../libs/utils/time');
    assert.equal(inVegetableReminderWindow(seoul(30, 22, 29)), false);
    assert.equal(inVegetableReminderWindow(seoul(30, 22, 30)), true);
    assert.equal(inVegetableReminderWindow(seoul(30, 23, 59)), true);
    assert.equal(inVegetableReminderWindow(seoul(1, 0, 0)), false);
    assert.equal(inVegetableReminderWindow(seoul(1, 1, 59)), false);
    assert.equal(inVegetableReminderWindow(seoul(1, 12, 0)), false);
});

test('vegetables can be ordered from 12:00 until 00:00', async () => {
    const { vegetableOrdersOpen } = await import('../libs/utils/time');
    assert.equal(vegetableOrdersOpen(seoul(30, 11, 59)), false);
    assert.equal(vegetableOrdersOpen(seoul(30, 12, 0)), true);
    assert.equal(vegetableOrdersOpen(seoul(30, 23, 59)), true);
    assert.equal(vegetableOrdersOpen(seoul(31, 0, 0)), true);      // 00:00 is the last minute
    assert.equal(vegetableOrdersOpen(seoul(31, 0, 1)), false);
    assert.equal(vegetableOrdersOpen(seoul(31, 6, 30)), false);
});
