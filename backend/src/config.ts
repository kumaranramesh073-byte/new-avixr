/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron Platform — Backend Config
   Loads and validates all environment variables.
   ═══════════════════════════════════════════════════════════════════════════ */

import 'dotenv/config';

// ── LLM provider resolution ────────────────────────────────────────────────
// Priority: explicit LLM_API_KEY (OpenRouter) > HF_TOKEN > GROQ_API_KEY
const explicitApiKey = process.env.LLM_API_KEY || '';
const hfToken = process.env.HF_TOKEN || '';
const groqApiKey = process.env.GROQ_API_KEY || '';

// sk-or- prefix means OpenRouter key — no need to set LLM_BASE_URL manually
const isOpenRouterKey = explicitApiKey.startsWith('sk-or-');
const llmBaseUrl = process.env.LLM_BASE_URL ||
    (isOpenRouterKey ? 'https://openrouter.ai/api/v1' : 'https://api.groq.com/openai/v1');
const isOpenRouter = isOpenRouterKey || llmBaseUrl.includes('openrouter.ai');
const useHF = !isOpenRouter && !explicitApiKey && !!hfToken;

const llmApiKey = explicitApiKey || (useHF ? hfToken : groqApiKey);
const llmProvider: 'openrouter' | 'huggingface' | 'groq' = isOpenRouter
    ? 'openrouter'
    : useHF ? 'huggingface' : 'groq';

const defaultModel = isOpenRouter
    ? 'openai/gpt-oss-120b'
    : useHF ? 'meta-llama/Llama-3.3-70B-Instruct:groq' : 'llama-3.3-70b-versatile';

// Comma-separated list of allowed front-end origins (in addition to any *.vercel.app)
const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5100')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

export const config = {
    port: parseInt(process.env.PORT || '3100', 10),
    corsOrigin: corsOrigins[0],
    corsOrigins,
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    // LLM
    llmProvider,
    llmBaseUrl,
    llmApiKey,
    model: process.env.LLM_MODEL || defaultModel,
    groqApiKey,
    openRouterApiKey: process.env.OPENROUTER_API_KEY || '',
    perplexityApiKey: process.env.PERPLEXITY_API_KEY || '',
    // Grounding search providers (primary → fallback chain)
    tavilyApiKey: process.env.TAVILY_API_KEY || '',
    xaiApiKey: process.env.XAI_API_KEY || '',
    // Real Financial API Providers (Server-side only)
    finnhubApiKey: (process.env.FINNHUB_API_KEY || '').trim(),
    alphaVantageApiKey: (process.env.ALPHA_VANTAGE_API_KEY || '').trim(),
    // Razorpay Payments (Server-side only — supports both rzp_test_* and rzp_live_*)
    razorpayKeyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
    razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
    razorpayStrictStartup:
        process.env.RAZORPAY_STRICT_STARTUP === 'true' || process.env.NODE_ENV === 'production',
    razorpayRequireLive: process.env.RAZORPAY_REQUIRE_LIVE === 'true',
} as const;

export function getRazorpayEnvValues() {
    return {
        keyId: (process.env.RAZORPAY_KEY_ID ?? config.razorpayKeyId).trim(),
        keySecret: (process.env.RAZORPAY_KEY_SECRET ?? config.razorpayKeySecret).trim(),
        webhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET ?? config.razorpayWebhookSecret).trim(),
        strictStartup:
            process.env.RAZORPAY_STRICT_STARTUP !== undefined
                ? process.env.RAZORPAY_STRICT_STARTUP === 'true'
                : config.razorpayStrictStartup || process.env.NODE_ENV === 'production',
        requireLive:
            process.env.RAZORPAY_REQUIRE_LIVE !== undefined
                ? process.env.RAZORPAY_REQUIRE_LIVE === 'true'
                : config.razorpayRequireLive,
    };
}

export function getRazorpayMode(): 'live' | 'test' | 'unconfigured' | 'invalid' {
    const { keyId } = getRazorpayEnvValues();
    if (!keyId) return 'unconfigured';
    if (keyId.startsWith('rzp_live_')) return 'live';
    if (keyId.startsWith('rzp_test_')) return 'test';
    return 'invalid';
}

export function getMissingRazorpayEnvVars(): string[] {
    const { keyId, keySecret, webhookSecret } = getRazorpayEnvValues();
    const missing: string[] = [];
    if (!keyId) missing.push('RAZORPAY_KEY_ID');
    if (!keySecret) missing.push('RAZORPAY_KEY_SECRET');
    if (!webhookSecret) missing.push('RAZORPAY_WEBHOOK_SECRET');
    return missing;
}

export function validateRazorpayStartupConfig(): void {
    const { strictStartup, requireLive } = getRazorpayEnvValues();
    const missing = getMissingRazorpayEnvVars();
    if (missing.length > 0) {
        const msg = `Missing required Razorpay environment variable(s): ${missing.join(', ')}`;
        if (strictStartup) {
            throw new Error(msg);
        }
        console.warn(`⚠️  ${msg} — Razorpay payment endpoints will return 503 until configured.`);
        return;
    }

    const mode = getRazorpayMode();
    if (mode === 'invalid') {
        const msg = 'Invalid RAZORPAY_KEY_ID prefix; expected rzp_test_* (Test Mode) or rzp_live_* (Live Mode).';
        if (strictStartup) {
            throw new Error(msg);
        }
        console.warn(`⚠️  ${msg}`);
        return;
    }

    if (mode === 'test') {
        if (requireLive) {
            throw new Error('RAZORPAY_REQUIRE_LIVE=true is set, but RAZORPAY_KEY_ID uses Test Mode (rzp_test_*).');
        }
        console.log('🧪 Razorpay TEST MODE enabled (rzp_test_*).');
    } else if (mode === 'live') {
        console.log('💳 Razorpay LIVE MODE enabled (rzp_live_*).');
    }
}

if (!config.llmApiKey) {
    console.warn('⚠️  No LLM credential set (LLM_API_KEY / HF_TOKEN / GROQ_API_KEY) — LLM calls will fail.');
} else {
    console.log(`🧠 LLM provider: ${config.llmProvider} · ${config.model} · ${config.llmBaseUrl}`);
}
if (!config.openRouterApiKey) {
    console.warn('⚠️  OPENROUTER_API_KEY is not set — Q-Simutron deep research will fail.');
}
if (!config.perplexityApiKey) {
    console.warn('⚠️  PERPLEXITY_API_KEY is not set — Q-Simutron web search will fail.');
}
