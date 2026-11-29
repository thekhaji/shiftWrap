import test from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { branchesWithoutCleaningReport, supplierLines, uniqueRecipients } from '../libs/utils/broadcast';
import { ProductCategory } from '../libs/enums/product.enum';
import { t } from '../libs/i18n';

const product = (name: string, category: ProductCategory) => ({ _id: new Types.ObjectId(), name, category, isActive: true }) as any;
const sut = product('Sut', ProductCategory.BOZORAKA);
const sosiska = product('Sosiska', ProductCategory.BOZORAKA);
const tahini = product('Tahini', ProductCategory.COREATIVE);
const rice = product('Rice', ProductCategory.DRY);
const all = [sut, sosiska, tahini, rice];

test('the supplier message lists every supplier and all its products, the same for every branch', () => {
    assert.deepEqual(supplierLines(all), [
        { supplier: 'BozorAka', names: ['Sut', 'Sosiska'] },
        { supplier: 'Coreative', names: ['Tahini'] },
    ]);                                                // Rice is not a supplier product; 세근상회 and Antep Lee have none yet
    assert.deepEqual(supplierLines([rice]), []);
});

test('only the suppliers the admin ticked are in the message', () => {
    assert.deepEqual(supplierLines(all, [ProductCategory.COREATIVE]), [{ supplier: 'Coreative', names: ['Tahini'] }]);
    assert.deepEqual(supplierLines(all, [ProductCategory.BOZORAKA, ProductCategory.COREATIVE]).map(l => l.supplier), ['BozorAka', 'Coreative']);
    assert.deepEqual(supplierLines(all, [ProductCategory.ANTEP_LEE]), []);   // a ticked supplier without products adds nothing
    assert.deepEqual(supplierLines(all, []), []);
});

test('only branches that sent none of the three cleaning decks are reminded', () => {
    const a = { _id: new Types.ObjectId(), name: 'A' } as any;
    const b = { _id: new Types.ObjectId(), name: 'B' } as any;
    const c = { _id: new Types.ObjectId(), name: 'C' } as any;
    // A sent two decks, B sent one: neither is reminded
    const due = branchesWithoutCleaningReport([a, b, c], [a._id.toString(), a._id.toString(), b._id.toString()]);
    assert.deepEqual(due.map(x => x.name), ['C']);
    assert.deepEqual(branchesWithoutCleaningReport([a], [a._id.toString()]), []);
});

test('a person who is in the list twice gets the message once', () => {
    const m = { telegramId: 1 } as any;
    assert.equal(uniqueRecipients([{ member: m }, { member: { telegramId: 2 } as any }, { member: m }]).length, 2);
});

test('the ready messages exist in every language and keep their placeholders', () => {
    for (const lang of ['uz', 'tr', 'en', 'ko'] as const) {
        const list = t(lang, 'bc.msg.supplierLine', { supplier: 'BozorAka', products: 'Sut, Sosiska' });
        const text = t(lang, 'bc.msg.suppliers', { list });
        assert.ok(text.includes('BozorAka') && text.includes('Sut, Sosiska'), lang);
        assert.ok(t(lang, 'bc.msg.cleaning').length > 20, lang);
    }
});
