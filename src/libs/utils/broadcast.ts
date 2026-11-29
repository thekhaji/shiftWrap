import { Branch } from '../types/branch';
import { Member } from '../types/member';
import { Product } from '../types/product';
import { ProductCategory, SUPPLIER_CATEGORY_NAMES } from '../enums/product.enum';

export interface Recipient {
    member: Member;
    branch?: Branch;
}

const SUPPLIERS = Object.keys(SUPPLIER_CATEGORY_NAMES) as ProductCategory[];

// For each supplier, the products this branch may really order (the ones granted to it).
// A supplier the branch has no products from is left out, so the message never offers what it cannot order.
export function supplierLines(branch: Branch, products: Product[]): { supplier: string; names: string[] }[] {
    const granted = new Set((branch.productIds ?? []).map(id => id.toString()));
    return SUPPLIERS.map(category => ({
        supplier: SUPPLIER_CATEGORY_NAMES[category]!,
        names: products.filter(p => p.category === category && granted.has(p._id.toString())).map(p => p.name),
    })).filter(l => l.names.length > 0);
}

// The branches that sent none of the three cleaning decks this week: only they are reminded.
export function branchesWithoutCleaningReport(branches: Branch[], sentBranchIds: string[]): Branch[] {
    const sent = new Set(sentBranchIds);
    return branches.filter(b => !sent.has(b._id.toString()));
}

// one message per person, whoever appears twice
export function uniqueRecipients(list: Recipient[]): Recipient[] {
    const seen = new Set<number>();
    return list.filter(r => (seen.has(r.member.telegramId) ? false : (seen.add(r.member.telegramId), true)));
}
