export enum ProductCategory {
    FRESH = 'FRESH', DRY = 'DRY', SAUCE = 'SAUCE', SPICE = 'SPICE', WRAP = 'WRAP',
    CONTAINER = 'CONTAINER', DISPOSABLE = 'DISPOSABLE', DINE_IN = 'DINE_IN',
    HYGIENE = 'HYGIENE', CLEANING = 'CLEANING', CASHIER = 'CASHIER',
    VEGETABLE = 'VEGETABLE',   // ordered daily: goes to the vegetable driver of the branch, never to the order group
    // one category per supplier: the order goes to the group headed "order to <supplier> by <branch>"
    BOZORAKA = 'BOZORAKA', COREATIVE = 'COREATIVE', SEGEUN = 'SEGEUN', ANTEP_LEE = 'ANTEP_LEE',
}

// the supplier categories, and the name each one carries at the top of the group message
export const SUPPLIER_CATEGORY_NAMES: Partial<Record<ProductCategory, string>> = {
    [ProductCategory.BOZORAKA]: 'BozorAka',
    [ProductCategory.COREATIVE]: 'Coreative',
    [ProductCategory.SEGEUN]: '세근상회',
    [ProductCategory.ANTEP_LEE]: 'Antep Lee',
};

// the supplier categories: every branch can order from them, they never need to be granted one by one
export const SUPPLIER_CATEGORIES = Object.keys(SUPPLIER_CATEGORY_NAMES) as ProductCategory[];

// products that have no order link and no note: the manager only chooses the quantity
export const CATEGORIES_WITHOUT_LINK: ProductCategory[] = [ProductCategory.VEGETABLE, ...(Object.keys(SUPPLIER_CATEGORY_NAMES) as ProductCategory[])];
