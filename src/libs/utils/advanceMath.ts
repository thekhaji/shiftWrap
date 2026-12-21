// Pure helpers for advances, kept apart from the database so they can be tested.

export const MAX_ADVANCE = 100_000_000;   // won: anything above is a typo

// "300000", "300,000", "300 000" -> 300000; anything else -> null
export function parseAmount(text: string): number | null {
    const cleaned = text.trim().replace(/[\s,._']/g, '');
    if (!/^\d+$/.test(cleaned)) return null;
    const value = Number(cleaned);
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_ADVANCE) return null;
    return value;
}

type RepaymentLike = { amount: number; status: string };

export function paidOf(repayments: RepaymentLike[]): number {
    return repayments.filter(r => r.status === 'ACCEPTED').reduce((sum, r) => sum + r.amount, 0);
}

// what is still owed: only repayments the boss accepted count
export function remainingOf(advance: { amount: number; repayments: RepaymentLike[] }): number {
    return Math.max(0, advance.amount - paidOf(advance.repayments));
}

export function hasPendingRepayment(repayments: RepaymentLike[]): boolean {
    return repayments.some(r => r.status === 'PENDING');
}

// 2026-12-22, in Seoul time
export function seoulDate(at: Date | string | number): string {
    return new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}
