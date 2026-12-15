export function isPlanRestrictionError(error: unknown): boolean {
    if (!error) return false;
    const msg = error instanceof Error ? error.message : String(error);
    const lower = msg.toLowerCase();
    return (
        lower.includes('http 403') ||
        lower.includes('403') && (lower.includes('plan') || lower.includes('upgrade') || lower.includes('free') || lower.includes('entitlement') || lower.includes('digital twin')) ||
        lower.includes('free_limit_reached') ||
        lower.includes('plan_upgrade_required')
    );
}
