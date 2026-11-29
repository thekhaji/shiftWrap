import dotenv from 'dotenv';
dotenv.config();
import mongoose from 'mongoose';
import ProductModel from '../schema/Product.model';
import BranchModel from '../schema/Branch.model';
import { ProductCategory } from '../libs/enums/product.enum';

// The supplier categories and their products. No link, no note: the manager only sets the quantity.
const SUPPLIER_PRODUCTS: Partial<Record<ProductCategory, string[]>> = {
    [ProductCategory.BOZORAKA]: ['Sut', 'Mohito Green', 'Mohito Red', 'Sosiska'],
    [ProductCategory.COREATIVE]: ['Pickle', 'Pickled Biber', 'Aci Biber Salcasi', 'Feta Cheese', 'Tahini'],
    [ProductCategory.SEGEUN]: ['Guruch', 'Nohot', 'Lental'],
    [ProductCategory.ANTEP_LEE]: ['Baklava'],
};

// npm run seed-suppliers                 creates the products (safe to run again: existing ones are left alone)
// npm run seed-suppliers -- --grant-all  also gives them to every branch of ours, so managers see them at once
async function main() {
    const grantAll = process.argv.includes('--grant-all');
    await mongoose.connect(process.env.MONGO_URL as string);
    console.log('MongoDB connected');

    const ids: mongoose.Types.ObjectId[] = [];
    for (const [key, names] of Object.entries(SUPPLIER_PRODUCTS) as [ProductCategory, string[]][]) {
        const category = key;
        for (const name of names) {
            const existing = await ProductModel.findOne({ name });
            if (existing) {
                console.log(`exists: ${name} (${existing.category}${existing.category === category ? '' : `, NOT ${category}: left as it is`})`);
                if (existing.category === category) ids.push(existing._id as mongoose.Types.ObjectId);
                continue;
            }
            const created = await ProductModel.create({ name, category, isActive: true });
            ids.push(created._id as mongoose.Types.ObjectId);
            console.log(`created: ${name} (${category})`);
        }
    }

    if (grantAll) {
        const res = await BranchModel.updateMany({ guest: { $ne: true } }, { $addToSet: { productIds: { $each: ids } } });
        console.log(`granted ${ids.length} products to ${res.modifiedCount} branch(es)`);
    } else {
        console.log('Not granted to any branch yet: use Branch settings > Storage products, or run again with --grant-all.');
    }
    await mongoose.disconnect();
}

main().catch((err) => {
    console.error('seed failed:', err);
    process.exit(1);
});
