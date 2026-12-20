/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron Platform — Server Entry Point
   Express + WebSocket server with CORS, JSON, morgan, and strict auth.
   ═══════════════════════════════════════════════════════════════════════════ */

import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { config, validateRazorpayStartupConfig } from './config.js';
import { authRouter } from './routes/auth.js';
import { dnaRouter } from './routes/dna.js';
import { newsRouter } from './routes/news.js';
import { sessionsRouter } from './routes/sessions.js';
import { simulateRouter } from './routes/simulate.js';
import { modulesRouter } from './routes/modules.js';
import { resourcesRouter } from './routes/resources.js';
import { agentsRouter } from './routes/agents.js';
import { researchRouter } from './routes/research.js';
import { monitoringRouter } from './routes/monitoring.js';
import { competitorsRouter } from './routes/competitors.js';
import { uploadsRouter } from './routes/uploads.js';
import {
    googleIntegrationsRouter,
    googleOAuthCallbackHandler,
} from './routes/googleIntegrations.js';
import { privacyRouter } from './routes/privacy.js';
import { paymentsRouter, razorpayWebhookHandler } from './routes/payments.js';
import { enterpriseConnectorsRouter } from './routes/enterpriseConnectors.js';
import { documentsRouter } from './routes/documents.js';
import { marketIntelligenceRouter } from './routes/marketIntelligence.js';
import billingRouter from './routes/billing.js';
import notificationsRouter from './routes/notifications.js';
import { accuracyRouter } from './routes/accuracy.js';
import { startCompetitorMonitor, stopCompetitorMonitor } from './services/competitorMonitor.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createWebSocketServer } from './ws.js';
import { requireAuth, requireAdmin } from './middleware/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

validateRazorpayStartupConfig();

const app = express();
app.disable('x-powered-by');

// ─── Security Headers ────────────────────────────────────────────────────────
app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    if (process.env.NODE_ENV === 'production') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }
    next();
});

// Explicit CORS allowlist (no wildcard *.vercel.app or `*` with credentials)
const DEFAULT_ALLOWED_ORIGINS = new Set<string>([
    ...config.corsOrigins.filter(o => o !== '*'),
    'https://q-simutron-liart.vercel.app',
    'https://qsimutron.avixr.in',
    'https://new-avixr-frontend.vercel.app',
]);

app.use(cors({
    origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        let normalizedOrigin = '';
        try {
            normalizedOrigin = new URL(origin).origin;
        } catch {
            return callback(null, false);
        }
        return DEFAULT_ALLOWED_ORIGINS.has(normalizedOrigin)
            ? callback(null, true)
            : callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
    credentials: true,
}));

// Bounded global API rate limiter (excludes webhook endpoint)
const globalRateBuckets = new Map<string, { count: number; resetAt: number }>();
const GLOBAL_RATE_WINDOW_MS = 60_000;
const GLOBAL_RATE_MAX = 300;
const GLOBAL_RATE_MAX_KEYS = 10_000;

app.use('/api', (req, res, next) => {
    if (req.path === '/health' || req.path === '/payments/webhook') return next();
    const now = Date.now();
    if (globalRateBuckets.size > GLOBAL_RATE_MAX_KEYS) {
        for (const [k, v] of globalRateBuckets) {
            if (now >= v.resetAt) globalRateBuckets.delete(k);
        }
    }
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let entry = globalRateBuckets.get(key);
    if (!entry || now >= entry.resetAt) {
        entry = { count: 0, resetAt: now + GLOBAL_RATE_WINDOW_MS };
        globalRateBuckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > GLOBAL_RATE_MAX) {
        return res.status(429).json({ error: 'Too many requests. Please slow down and try again.' });
    }
    return next();
});

// Raw request body MUST be preserved before express.json() for Razorpay webhook HMAC verification
app.post('/api/payments/webhook', express.raw({ type: 'application/json', limit: '1mb' }), razorpayWebhookHandler);

app.use(express.json({ limit: '2mb' }));
app.use(morgan('dev'));

// ─── Health ───────────────────────────────────────────────────────────────────

app.get('/api/health', (_req, res) => {
    res.json({
        status: 'ok',
        version: '1.0.0',
        timestamp: new Date().toISOString(),
    });
});

// ─── Static Files ────────────────────────────────────────────────────────────

const staticPath = path.join(__dirname, '../../frontend/dist');
const hasFrontend = fs.existsSync(path.join(staticPath, 'index.html'));
if (hasFrontend) app.use(express.static(staticPath));

// ─── API Routes ──────────────────────────────────────────────────────────────

app.use('/api/auth', requireAuth, authRouter);
app.use('/api/dna', requireAuth, dnaRouter);
app.use('/api/news', requireAuth, newsRouter);
app.use('/api/sessions', requireAuth, simulateRouter);
app.use('/api/sessions', requireAuth, sessionsRouter);
app.use('/api/modules', requireAuth, modulesRouter);
app.use('/api/agents', requireAuth, agentsRouter);
app.use('/api', requireAuth, resourcesRouter);
app.use('/api/research', requireAuth, researchRouter);
app.use('/api/monitoring', requireAuth, requireAdmin, monitoringRouter);
app.use('/api/competitors', requireAuth, competitorsRouter);
app.get('/api/integrations/google/callback', googleOAuthCallbackHandler);
app.use('/api/integrations/google', requireAuth, googleIntegrationsRouter);
app.use('/api/uploads', requireAuth, uploadsRouter);
app.use('/api/privacy', requireAuth, privacyRouter);
app.use('/api/account', requireAuth, privacyRouter);
app.use('/api/payments', requireAuth, paymentsRouter);
app.use('/api/enterprise-connectors', requireAuth, enterpriseConnectorsRouter);
app.use('/api/documents', requireAuth, documentsRouter);
app.use('/api/market-intelligence', requireAuth, marketIntelligenceRouter);
app.use('/api/billing', requireAuth, billingRouter);
app.use('/api/notifications', requireAuth, notificationsRouter);
app.use('/api/accuracy', requireAuth, accuracyRouter);

// ─── SPA Fallback ────────────────────────────────────────────────────────────

app.get('*', (_req, res) => {
    if (_req.path.startsWith('/api')) {
        return res.status(404).json({ error: 'API route not found' });
    }
    if (hasFrontend) {
        return res.sendFile(path.join(staticPath, 'index.html'));
    }
    return res.json({ service: 'q-simutron-backend', status: 'ok', api: '/api' });
});

// ─── Error Handler ───────────────────────────────────────────────────────────

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Server] Unhandled error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
});

// ─── HTTP + WebSocket Server ─────────────────────────────────────────────────

const server = http.createServer(app);
createWebSocketServer(server);

server.listen(config.port, '0.0.0.0', () => {
    console.log(`\n╔════════════════════════════════════════════════╗`);
    console.log(`║  🚀 Q-Simutron Platform — Backend              ║`);
    console.log(`║     http://localhost:${config.port}                      ║`);
    console.log(`║     WebSocket: ws://localhost:${config.port}/ws          ║`);
    console.log(`║     CORS Origin: ${config.corsOrigin.padEnd(28)} ║`);
    console.log(`╚════════════════════════════════════════════════╝\n`);
    startCompetitorMonitor();
});

process.on('SIGTERM', () => {
    console.log('[Server] SIGTERM received, shutting down...');
    stopCompetitorMonitor();
    server.close(() => process.exit(0));
});

process.on('SIGINT', () => {
    console.log('[Server] SIGINT received, shutting down...');
    stopCompetitorMonitor();
    server.close(() => process.exit(0));
});
