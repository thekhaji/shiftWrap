import { OrderItem } from '../types/order';

// More of the same vegetables for an order: quantities of a product already in it are added up, new products are appended.
export function mergeItems(current: OrderItem[], extra: OrderItem[]): OrderItem[] {
    const merged = current.map(i => ({ ...i }));
    for (const add of extra) {
        const found = merged.find(i => i.productId.toString() === add.productId.toString());
        if (found) found.qty = Math.min(9999, (found.qty ?? 1) + (add.qty ?? 1));
        else merged.push({ ...add });
    }
    return merged;
}
