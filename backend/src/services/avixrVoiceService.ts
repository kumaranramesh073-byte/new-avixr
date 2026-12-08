/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 7: Voice Intelligence Service (STT & TTS)
   - Strict MIME, size (10MB), and duration (120s) validation
   - Tenant-aware rate limiting, timeout handling, sanitized errors
   - No raw audio logging or unnecessary storage
   - Graceful degradation when provider credentials are not configured
   ═══════════════════════════════════════════════════════════════════════════ */

export class VoiceServiceError extends Error {
    public readonly statusCode: number;
    public readonly code: string;

    constructor(statusCode: number, code: string, message: string) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

export interface SttResult {
    transcript: string;
    language: string;
    confidence: number;
    provider: string;
    latencyMs: number;
}

export interface TtsResult {
    audioBase64: string;
    mimeType: string;
    voice: string;
    provider: string;
    latencyMs: number;
}

export interface SttProvider {
    readonly name: string;
    isConfigured(): boolean;
    transcribe(audio: Buffer, mimeType: string, language: string, timeoutMs: number): Promise<Omit<SttResult, 'provider' | 'latencyMs'>>;
}

export interface TtsProvider {
    readonly name: string;
    isConfigured(): boolean;
    synthesize(text: string, voice: string, timeoutMs: number): Promise<Omit<TtsResult, 'provider' | 'latencyMs'>>;
}

const ALLOWED_AUDIO_MIMES = new Set([
    'audio/webm',
    'audio/wav',
    'audio/wave',
    'audio/x-wav',
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/ogg',
]);

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_TTS_CHARS = 2000;

export class GroqWhisperSttProvider implements SttProvider {
    public readonly name = 'groq-whisper';

    isConfigured(): boolean {
        return Boolean(process.env.GROQ_API_KEY?.trim());
    }

    async transcribe(
        audio: Buffer,
        mimeType: string,
        language: string,
        timeoutMs: number
    ): Promise<Omit<SttResult, 'provider' | 'latencyMs'>> {
        const apiKey = process.env.GROQ_API_KEY?.trim();
        if (!apiKey) {
            throw new VoiceServiceError(503, 'STT_NOT_CONFIGURED', 'Speech-to-text provider is not configured.');
        }

        const form = new FormData();
        const ext = mimeType.includes('wav') ? 'wav' : mimeType.includes('mp3') || mimeType.includes('mpeg') ? 'mp3' : 'webm';
        form.append('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `audio.${ext}`);
        form.append('model', 'whisper-large-v3-turbo');
        form.append('language', language);

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}` },
                body: form,
                signal: controller.signal,
            });
            if (!res.ok) {
                throw new VoiceServiceError(502, 'STT_PROVIDER_ERROR', `STT provider returned HTTP ${res.status}`);
            }
            const data = (await res.json()) as { text?: string };
            return {
                transcript: String(data.text ?? '').trim(),
                language,
                confidence: 0.9,
            };
        } catch (err) {
            if (err instanceof VoiceServiceError) throw err;
            if ((err as Error)?.name === 'AbortError') {
                throw new VoiceServiceError(504, 'STT_TIMEOUT', 'Speech-to-text request timed out.');
            }
            throw new VoiceServiceError(502, 'STT_PROVIDER_ERROR', 'Speech-to-text provider unavailable.');
        } finally {
            clearTimeout(timer);
        }
    }
}

export class OpenAiTtsProvider implements TtsProvider {
    public readonly name = 'openai-tts';

    isConfigured(): boolean {
        return Boolean(process.env.OPENAI_API_KEY?.trim());
    }

    async synthesize(
        text: string,
        voice: string,
        timeoutMs: number
    ): Promise<Omit<TtsResult, 'provider' | 'latencyMs'>> {
        const apiKey = process.env.OPENAI_API_KEY?.trim();
        if (!apiKey) {
            throw new VoiceServiceError(503, 'TTS_NOT_CONFIGURED', 'Text-to-speech provider is not configured.');
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch('https://api.openai.com/v1/audio/speech', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    model: 'gpt-4o-mini-tts',
                    input: text,
                    voice: voice || 'alloy',
                    response_format: 'mp3',
                }),
                signal: controller.signal,
            });
            if (!res.ok) {
                throw new VoiceServiceError(502, 'TTS_PROVIDER_ERROR', `TTS provider returned HTTP ${res.status}`);
            }
            const arrayBuf = await res.arrayBuffer();
            if (!arrayBuf || arrayBuf.byteLength === 0) {
                throw new VoiceServiceError(502, 'TTS_INVALID_RESPONSE', 'TTS provider returned empty audio.');
            }
            return {
                audioBase64: Buffer.from(arrayBuf).toString('base64'),
                mimeType: 'audio/mpeg',
                voice: voice || 'alloy',
            };
        } catch (err) {
            if (err instanceof VoiceServiceError) throw err;
            if ((err as Error)?.name === 'AbortError') {
                throw new VoiceServiceError(504, 'TTS_TIMEOUT', 'Text-to-speech request timed out.');
            }
            throw new VoiceServiceError(502, 'TTS_PROVIDER_ERROR', 'Text-to-speech provider unavailable.');
        } finally {
            clearTimeout(timer);
        }
    }
}

export class UnconfiguredTtsProvider implements TtsProvider {
    public readonly name = 'tts-unconfigured';

    isConfigured(): boolean {
        return false;
    }

    async synthesize(): Promise<Omit<TtsResult, 'provider' | 'latencyMs'>> {
        throw new VoiceServiceError(503, 'TTS_NOT_CONFIGURED', 'Text-to-speech provider is not configured.');
    }
}

export class AvixrVoiceService {
    private readonly stt: SttProvider;
    private readonly tts: TtsProvider;
    private readonly rateBuckets = new Map<string, { count: number; resetAt: number }>();
    private readonly maxRequestsPerMinute: number;

    constructor(options?: { stt?: SttProvider; tts?: TtsProvider; maxRequestsPerMinute?: number }) {
        this.stt = options?.stt ?? new GroqWhisperSttProvider();
        this.tts = options?.tts ?? new OpenAiTtsProvider();
        this.maxRequestsPerMinute = options?.maxRequestsPerMinute ?? 20;
    }

    private enforceRateLimit(tenantKey: string): void {
        const now = Date.now();
        const bucket = this.rateBuckets.get(tenantKey);
        if (!bucket || bucket.resetAt <= now) {
            this.rateBuckets.set(tenantKey, { count: 1, resetAt: now + 60_000 });
            return;
        }
        if (bucket.count >= this.maxRequestsPerMinute) {
            throw new VoiceServiceError(429, 'RATE_LIMITED', 'Voice rate limit exceeded. Please wait before retrying.');
        }
        bucket.count += 1;
    }

    getHealth(): {
        stt: { configured: boolean; provider: string; status: 'configured' | 'not_configured' };
        tts: { configured: boolean; provider: string; status: 'configured' | 'not_configured' };
    } {
        return {
            stt: {
                configured: this.stt.isConfigured(),
                provider: this.stt.name,
                status: this.stt.isConfigured() ? 'configured' : 'not_configured',
            },
            tts: {
                configured: this.tts.isConfigured(),
                provider: this.tts.name,
                status: this.tts.isConfigured() ? 'configured' : 'not_configured',
            },
        };
    }

    async transcribeAudio(
        tenantKey: string,
        input: { buffer: Buffer; mimeType: string; language?: string; durationSeconds?: number; timeoutMs?: number }
    ): Promise<SttResult> {
        this.enforceRateLimit(tenantKey);

        const mime = (input.mimeType ?? '').split(';')[0].trim().toLowerCase();
        if (!ALLOWED_AUDIO_MIMES.has(mime)) {
            throw new VoiceServiceError(400, 'INVALID_MIME_TYPE', `Unsupported audio MIME type: ${mime || 'unknown'}`);
        }
        if (!input.buffer || input.buffer.length === 0) {
            throw new VoiceServiceError(400, 'EMPTY_AUDIO', 'Audio payload cannot be empty.');
        }
        if (input.buffer.length > MAX_AUDIO_BYTES) {
            throw new VoiceServiceError(413, 'AUDIO_TOO_LARGE', 'Audio file exceeds 10MB limit.');
        }
        if (input.durationSeconds !== undefined && (input.durationSeconds <= 0 || input.durationSeconds > 120)) {
            throw new VoiceServiceError(400, 'INVALID_DURATION', 'Audio duration must be between 1 and 120 seconds.');
        }

        const started = Date.now();
        const res = await this.stt.transcribe(
            input.buffer,
            mime,
            input.language?.trim() || 'en',
            input.timeoutMs ?? 15_000
        );
        return {
            ...res,
            provider: this.stt.name,
            latencyMs: Date.now() - started,
        };
    }

    async synthesizeSpeech(
        tenantKey: string,
        input: { text: string; voice?: string; timeoutMs?: number }
    ): Promise<TtsResult> {
        this.enforceRateLimit(tenantKey);

        const text = (input.text ?? '').trim();
        if (!text) {
            throw new VoiceServiceError(400, 'EMPTY_TEXT', 'Text for speech synthesis cannot be empty.');
        }
        if (text.length > MAX_TTS_CHARS) {
            throw new VoiceServiceError(400, 'TEXT_TOO_LONG', `Text exceeds ${MAX_TTS_CHARS} character limit.`);
        }

        const started = Date.now();
        const voice = input.voice?.trim() || 'alloy';
        const res = await this.tts.synthesize(text, voice, input.timeoutMs ?? 15_000);
        return {
            ...res,
            provider: this.tts.name,
            latencyMs: Date.now() - started,
        };
    }
}
