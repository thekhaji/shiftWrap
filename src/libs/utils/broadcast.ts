import { Branch } from '../types/branch';
import { Member } from '../types/member';
import { Product } from '../types/product';
import { ProductCategory, SUPPLIER_CATEGORY_NAMES } from '../enums/product.enum';

export interface Recipient {
    member: Member;
    branch?: Branch;
}

export const SUPPLIERS = Object.keys(SUPPLIER_CATEGORY_NAMES) as ProductCategory[];

// Every supplier and its products: all branches can order all of them, so every branch gets the same list.
// `only`: the suppliers the admin chose (they deliver on different days); everything when omitted.
export function supplierLines(products: Product[], only?: ProductCategory[]): { supplier: string; names: string[] }[] {
    return SUPPLIERS.filter(category => !only || only.includes(category)).map(category => ({
        supplier: SUPPLIER_CATEGORY_NAMES[category]!,
        names: products.filter(p => p.category === category).map(p => p.name),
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
