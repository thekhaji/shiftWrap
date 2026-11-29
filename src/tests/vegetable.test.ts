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
