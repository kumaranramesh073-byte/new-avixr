/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Standalone Durable Background Worker Entrypoint
   Run via: `npm run worker:market-intel` (or Render Background Worker / Cron)
   Requires `MARKET_INTEL_ENABLED=true` to execute scheduled ticks.
   ═══════════════════════════════════════════════════════════════════════════ */

import 'dotenv/config';
import {
    MarketIngestionWorker,
    MarketNewsIngestionService,
    SupabaseMarketIntelligenceStore,
} from '../services/marketIntelligence/index.js';

async function main(): Promise<void> {
    const store = new SupabaseMarketIntelligenceStore();
    const ingestionService = new MarketNewsIngestionService({ store });
    const worker = new MarketIngestionWorker({ store, ingestionService });

    const handleSignal = async (signal: string) => {
        console.log(`[MarketIntelWorker] Received ${signal}, shutting down gracefully...`);
        await worker.shutdown();
        process.exit(0);
    };

    process.on('SIGINT', () => void handleSignal('SIGINT'));
    process.on('SIGTERM', () => void handleSignal('SIGTERM'));

    if (process.env.MARKET_INTEL_RUN_ONCE === 'true') {
        await worker.initialize();
        const res = await worker.runTick({ force: true });
        console.log('[MarketIntelWorker] Single tick complete:', JSON.stringify(res));
        process.exit(0);
    }

    console.log('[MarketIntelWorker] Starting durable polling loop...');
    await worker.startLoop();
}

main().catch((err) => {
    console.error('[MarketIntelWorker] Fatal error:', err);
    process.exit(1);
});
