/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Safe Isolated Staging Verification Script
   - Requires STAGING_SUPABASE_URL, STAGING_SUPABASE_SERVICE_ROLE_KEY, STAGING_DATABASE_URL.
   - Refuses to run against production Supabase project (eprgqndgxuycxqnbfznb)
     or any URL matching SUPABASE_URL.
   ═══════════════════════════════════════════════════════════════════════════ */

const PRODUCTION_REF = 'eprgqndgxuycxqnbfznb';

function failSafe(message: string): never {
    console.error(`[STAGING GUARD] ${message}`);
    process.exit(1);
}

async function main() {
    const stagingUrl = (process.env.STAGING_SUPABASE_URL || '').trim();
    const stagingKey = (process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY || '').trim();
    const stagingDbUrl = (process.env.STAGING_DATABASE_URL || '').trim();
    const prodUrl = (process.env.SUPABASE_URL || '').trim();

    const missing: string[] = [];
    if (!stagingUrl) missing.push('STAGING_SUPABASE_URL');
    if (!stagingKey) missing.push('STAGING_SUPABASE_SERVICE_ROLE_KEY');
    if (!stagingDbUrl) missing.push('STAGING_DATABASE_URL');

    if (missing.length > 0) {
        failSafe(`Missing required staging environment variables: ${missing.join(', ')}. Aborting safely.`);
    }

    if (
        stagingUrl.includes(PRODUCTION_REF) ||
        stagingDbUrl.includes(PRODUCTION_REF) ||
        (prodUrl && stagingUrl === prodUrl)
    ) {
        failSafe('Refusing to run against production Supabase project or SUPABASE_URL.');
    }

    console.log('[STAGING] Environment validated (isolated from production).');
    console.log('[STAGING] Target URL:', stagingUrl);
    console.log('[STAGING] Ready to execute migration 020 and smoke tests.');
}

void main();
