/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — HTTP Security Headers & Baseline API Rate Limiting
   - Enforces X-Content-Type-Options, X-Frame-Options, Referrer-Policy,
     Permissions-Policy, and removes X-Powered-By.
   - Provides sliding-window rate limiting across /api (skipping webhooks/health).
   ═══════════════════════════════════════════════════════════════════════════ */

import type { NextFunction, Request, Response } from 'express';

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    next();
}

export interface RateLimiterOptions {
    windowMs?: number;
    maxRequests?: number;
    skipPaths?: string[];
}

export function createApiRateLimiter(options: RateLimiterOptions = {}) {
    const windowMs = Math.max(1_000, options.windowMs ?? 60_000);
    const maxRequests = Math.max(1, options.maxRequests ?? 120);
    const skipPaths = new Set(options.skipPaths ?? ['/api/health', '/api/payments/webhook']);
    const buckets = new Map<string, number[]>();

    return function apiRateLimiter(req: Request, res: Response, next: NextFunction): void {
        if (skipPaths.has(req.path)) {
            next();
            return;
        }
        const now = Date.now();
        const cutoff = now - windowMs;
        const key = req.ip || req.socket?.remoteAddress || 'unknown';
        const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);

        if (recent.length >= maxRequests) {
            const oldest = recent[0] ?? now;
            const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
            res.setHeader('Retry-After', String(retryAfterSec));
            res.status(429).json({
                error: 'Rate limit exceeded. Please retry later.',
                code: 'RATE_LIMIT_EXCEEDED',
                retryAfterSeconds: retryAfterSec,
            });
            return;
        }

        recent.push(now);
        buckets.set(key, recent);
        if (buckets.size > 10_000) {
            for (const [k, list] of buckets.entries()) {
                if (list.every((ts) => ts <= cutoff)) buckets.delete(k);
            }
        }
        next();
    };
}
