/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 12: Modular Embedding Provider Architecture
   Connects to a genuine OpenAI-compatible embedding endpoint using env vars.
   Validates model, vector dimensions, finite values, and non-zero norms.
   Never generates random, zero-filled, or placeholder embeddings.
   ═══════════════════════════════════════════════════════════════════════════ */

import { StructuredDocumentError } from './types.js';

export const DEFAULT_EMBEDDING_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';
export const DEFAULT_EMBEDDING_DIMENSIONS = 1536;
export const DEFAULT_EMBEDDING_BATCH_SIZE = 32;
export const DEFAULT_EMBEDDING_TIMEOUT_MS = 15_000;
export const DEFAULT_EMBEDDING_MAX_RETRIES = 2;

export interface EmbeddingBatchResult {
    model: string;
    dimensions: number;
    vectors: number[][];
    totalTokens?: number;
}

export interface EmbeddingHealthStatus {
    available: boolean;
    providerName: string;
    model: string;
    dimensions: number;
    configured: boolean;
    error?: string;
}

export interface EmbeddingProvider {
    readonly providerName: string;
    readonly model: string;
    readonly dimensions: number;
    embedTexts(texts: string[]): Promise<EmbeddingBatchResult>;
    healthCheck(): Promise<EmbeddingHealthStatus>;
}

export interface OpenAIEmbeddingProviderConfig {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    dimensions?: number;
    batchSize?: number;
    timeoutMs?: number;
    maxRetries?: number;
    fetchFn?: typeof fetch;
    sleepFn?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function validateEmbeddingVector(
    vector: unknown,
    expectedDimensions: number,
    indexLabel = '0'
): number[] {
    if (!Array.isArray(vector)) {
        throw new StructuredDocumentError(
            'EMBEDDING_FAILED',
            `Embedding vector at index ${indexLabel} is not an array.`
        );
    }
    if (vector.length !== expectedDimensions) {
        throw new StructuredDocumentError(
            'EMBEDDING_FAILED',
            `Embedding vector dimension mismatch at index ${indexLabel}: expected ${expectedDimensions}, got ${vector.length}.`
        );
    }

    let squaredNorm = 0;
    const validated = new Array<number>(expectedDimensions);
    for (let i = 0; i < expectedDimensions; i += 1) {
        const val = vector[i];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new StructuredDocumentError(
                'EMBEDDING_FAILED',
                `Embedding vector at index ${indexLabel} contains non-finite value at position ${i}.`
            );
        }
        squaredNorm += val * val;
        validated[i] = val;
    }

    if (squaredNorm <= 0) {
        throw new StructuredDocumentError(
            'EMBEDDING_FAILED',
            `Embedding vector at index ${indexLabel} has zero magnitude.`
        );
    }

    return validated;
}

export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
    readonly providerName = 'openai_compatible';
    readonly model: string;
    readonly dimensions: number;

    private readonly apiKey: string;
    private readonly baseUrl: string;
    private readonly batchSize: number;
    private readonly timeoutMs: number;
    private readonly maxRetries: number;
    private readonly fetchFn: typeof fetch;
    private readonly sleepFn: (ms: number) => Promise<void>;

    constructor(config: OpenAIEmbeddingProviderConfig = {}) {
        const rawKey =
            config.apiKey ??
            process.env.EMBEDDING_API_KEY ??
            process.env.OPENAI_API_KEY ??
            '';
        this.apiKey = rawKey.trim();

        const rawBase =
            config.baseUrl ??
            process.env.EMBEDDING_BASE_URL ??
            DEFAULT_EMBEDDING_BASE_URL;
        this.baseUrl = rawBase.replace(/\/+$/, '');

        const rawModel =
            config.model ??
            process.env.EMBEDDING_MODEL ??
            DEFAULT_EMBEDDING_MODEL;
        this.model = rawModel.trim();
        if (!this.model) {
            throw new StructuredDocumentError(
                'EMBEDDING_UNAVAILABLE',
                'Embedding model name must be a non-empty string.'
            );
        }

        const rawDims =
            config.dimensions ??
            (process.env.EMBEDDING_DIMENSIONS
                ? Number.parseInt(process.env.EMBEDDING_DIMENSIONS, 10)
                : DEFAULT_EMBEDDING_DIMENSIONS);
        if (!Number.isInteger(rawDims) || rawDims <= 0 || rawDims > 4096) {
            throw new StructuredDocumentError(
                'EMBEDDING_UNAVAILABLE',
                `Invalid embedding dimensions: ${rawDims}. Expected integer between 1 and 4096.`
            );
        }
        this.dimensions = rawDims;

        const rawBatch =
            config.batchSize ??
            (process.env.EMBEDDING_BATCH_SIZE
                ? Number.parseInt(process.env.EMBEDDING_BATCH_SIZE, 10)
                : DEFAULT_EMBEDDING_BATCH_SIZE);
        this.batchSize =
            Number.isInteger(rawBatch) && rawBatch > 0 ? Math.min(rawBatch, 128) : DEFAULT_EMBEDDING_BATCH_SIZE;

        const rawTimeout = config.timeoutMs ?? DEFAULT_EMBEDDING_TIMEOUT_MS;
        this.timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_EMBEDDING_TIMEOUT_MS;

        const rawRetries = config.maxRetries ?? DEFAULT_EMBEDDING_MAX_RETRIES;
        this.maxRetries = Number.isInteger(rawRetries) && rawRetries >= 0 ? Math.min(rawRetries, 5) : DEFAULT_EMBEDDING_MAX_RETRIES;

        this.fetchFn = config.fetchFn ?? fetch;
        this.sleepFn = config.sleepFn ?? defaultSleep;
    }

    async healthCheck(): Promise<EmbeddingHealthStatus> {
        if (!this.apiKey) {
            return {
                available: false,
                providerName: this.providerName,
                model: this.model,
                dimensions: this.dimensions,
                configured: false,
                error: 'EMBEDDING_API_KEY (or OPENAI_API_KEY) is not configured.',
            };
        }
        return {
            available: true,
            providerName: this.providerName,
            model: this.model,
            dimensions: this.dimensions,
            configured: true,
        };
    }

    async embedTexts(texts: string[]): Promise<EmbeddingBatchResult> {
        if (!Array.isArray(texts) || texts.length === 0) {
            throw new StructuredDocumentError(
                'VALIDATION_FAILED',
                'embedTexts requires at least one non-empty text input.'
            );
        }
        if (!this.apiKey) {
            throw new StructuredDocumentError(
                'EMBEDDING_UNAVAILABLE',
                'Embedding provider is not configured: missing EMBEDDING_API_KEY or OPENAI_API_KEY.'
            );
        }

        const sanitizedInputs = texts.map((t, idx) => {
            if (typeof t !== 'string' || !t.trim()) {
                throw new StructuredDocumentError(
                    'VALIDATION_FAILED',
                    `Embedding input at index ${idx} must be a non-empty string.`
                );
            }
            return t;
        });

        const allVectors: number[][] = [];
        let totalTokens = 0;

        for (let offset = 0; offset < sanitizedInputs.length; offset += this.batchSize) {
            const batch = sanitizedInputs.slice(offset, offset + this.batchSize);
            const batchResult = await this.embedBatchWithRetry(batch);
            allVectors.push(...batchResult.vectors);
            totalTokens += batchResult.totalTokens ?? 0;
        }

        return {
            model: this.model,
            dimensions: this.dimensions,
            vectors: allVectors,
            totalTokens: totalTokens > 0 ? totalTokens : undefined,
        };
    }

    private async embedBatchWithRetry(batch: string[]): Promise<EmbeddingBatchResult> {
        let lastError: unknown;

        for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
            if (attempt > 0) {
                const backoffMs = Math.min(2000, 150 * 2 ** (attempt - 1));
                await this.sleepFn(backoffMs);
            }

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), this.timeoutMs);

            try {
                const response = await this.fetchFn(`${this.baseUrl}/embeddings`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${this.apiKey}`,
                    },
                    body: JSON.stringify({
                        model: this.model,
                        input: batch,
                        dimensions: this.dimensions,
                    }),
                    signal: controller.signal,
                });

                clearTimeout(timer);

                if (response.status === 429 || response.status >= 500) {
                    const errText = await response.text().catch(() => '');
                    lastError = new StructuredDocumentError(
                        'EMBEDDING_FAILED',
                        `Embedding provider returned HTTP ${response.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`
                    );
                    if (attempt < this.maxRetries) {
                        const retryAfterHeader = response.headers?.get?.('retry-after');
                        const retryAfterSec = retryAfterHeader ? Number.parseFloat(retryAfterHeader) : NaN;
                        if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 10) {
                            await this.sleepFn(retryAfterSec * 1000);
                        }
                        continue;
                    }
                    throw lastError;
                }

                if (!response.ok) {
                    const errText = await response.text().catch(() => '');
                    throw new StructuredDocumentError(
                        'EMBEDDING_FAILED',
                        `Embedding provider rejected request (HTTP ${response.status})${errText ? `: ${errText.slice(0, 180)}` : ''}`
                    );
                }

                const payload = (await response.json()) as {
                    model?: string;
                    data?: Array<{ index?: number; embedding?: unknown }>;
                    usage?: { total_tokens?: number };
                };

                if (!payload || !Array.isArray(payload.data) || payload.data.length !== batch.length) {
                    throw new StructuredDocumentError(
                        'EMBEDDING_FAILED',
                        `Embedding provider returned ${Array.isArray(payload?.data) ? payload.data.length : 0} vectors for ${batch.length} inputs.`
                    );
                }

                const ordered = [...payload.data].sort(
                    (a, b) => (a.index ?? 0) - (b.index ?? 0)
                );

                const vectors = ordered.map((item, idx) =>
                    validateEmbeddingVector(item?.embedding, this.dimensions, String(idx))
                );

                return {
                    model: payload.model || this.model,
                    dimensions: this.dimensions,
                    vectors,
                    totalTokens: payload.usage?.total_tokens,
                };
            } catch (err: any) {
                clearTimeout(timer);
                if (err instanceof StructuredDocumentError && !err.message.includes('HTTP 429') && !err.message.includes('HTTP 5')) {
                    throw err;
                }
                if (err?.name === 'AbortError') {
                    lastError = new StructuredDocumentError(
                        'EMBEDDING_FAILED',
                        `Embedding request timed out after ${this.timeoutMs}ms.`
                    );
                } else if (err instanceof StructuredDocumentError) {
                    lastError = err;
                } else {
                    lastError = new StructuredDocumentError(
                        'EMBEDDING_FAILED',
                        `Embedding network error: ${err?.message || 'Unknown error'}`
                    );
                }
                if (attempt >= this.maxRetries) {
                    throw lastError;
                }
            }
        }

        throw lastError instanceof Error
            ? lastError
            : new StructuredDocumentError('EMBEDDING_FAILED', 'Embedding generation failed.');
    }
}
