/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11 Extension: Operational OCR & PDF Rasterization
   - Renders scanned/image-only PDF pages via `pdfjs-dist` + `@napi-rs/canvas`
     (supports JPEG, PNG, CCITT, JBIG2, FlateDecode, and rotated pages).
   - Runs real `tesseract.js` OCR locally using bundled `@tesseract.js-data/eng`
     and `@tesseract.js-data/tam` language data (zero runtime CDN dependency).
   - Provides `checkOcrHealth()` for startup/runtime readiness checks.
   ═══════════════════════════════════════════════════════════════════════════ */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_OCR_LANGUAGES = ['eng', 'tam'] as const;
export const MAX_OCR_PAGES = 50;
export const MAX_OCR_IMAGE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_OCR_PAGE_TIMEOUT_MS = 20_000;
const MAX_RENDER_DIMENSION_PX = 3_000;
const DEFAULT_RENDER_SCALE = 2.0;

const require = createRequire(import.meta.url);

export type OcrPageStatus = 'ocr_completed' | 'unreadable' | 'skipped';

export interface OcrPageImage {
    pageNumber: number;
    mimeType: 'image/jpeg' | 'image/png' | 'application/octet-stream';
    imageBuffer: Buffer;
    rotationDegrees?: number;
}

export interface OcrPageResult {
    pageNumber: number;
    status: OcrPageStatus;
    text: string;
    confidence: number | null;
    error?: string;
}

export interface OcrOptions {
    languages?: readonly string[];
    timeoutMs?: number;
    maxPages?: number;
}

export interface OcrProvider {
    readonly name: string;
    recognizePage(page: OcrPageImage, options?: OcrOptions): Promise<OcrPageResult>;
}

export interface OcrMetadataSummary {
    ocrApplied: boolean;
    ocrProvider: string | null;
    ocrLanguages: string[];
    ocrPageCount: number;
    unreadablePageCount: number;
    pages: OcrPageResult[];
}

export interface OcrHealthStatus {
    available: boolean;
    engine: string;
    pdfRenderer: string;
    languages: Record<string, boolean>;
    missingLanguages: string[];
    errors: string[];
}

function resolveLanguageTrainedDataFile(langCode: string): string | null {
    try {
        const pkg = require(`@tesseract.js-data/${langCode}`) as {
            langPath?: string;
            gzip?: boolean;
        };
        if (!pkg?.langPath) return null;
        const ext = pkg.gzip === false ? '.traineddata' : '.traineddata.gz';
        const fullPath = path.join(pkg.langPath, `${langCode}${ext}`);
        return fs.existsSync(fullPath) ? fullPath : null;
    } catch {
        return null;
    }
}

/**
 * Stages bundled `@tesseract.js-data/*` `.traineddata.gz` files into a single
 * local runtime directory so `tesseract.js` can load multiple languages (`eng+tam`)
 * offline without any external CDN fetch.
 */
export function resolveOcrLanguageDir(languages: readonly string[]): string {
    const dir = path.join(os.tmpdir(), 'qsimutron-tesseract-lang');
    fs.mkdirSync(dir, { recursive: true });

    for (const lang of languages) {
        const src = resolveLanguageTrainedDataFile(lang);
        if (!src) {
            throw new Error(
                `Missing bundled OCR language data for '${lang}' (@tesseract.js-data/${lang}).`
            );
        }
        const dest = path.join(dir, path.basename(src));
        if (!fs.existsSync(dest)) {
            fs.copyFileSync(src, dest);
        }
    }
    return dir;
}

/**
 * Verifies that `tesseract.js`, `pdfjs-dist`, `@napi-rs/canvas`, and all
 * required language data files are available at runtime.
 */
export async function checkOcrHealth(
    languages: readonly string[] = DEFAULT_OCR_LANGUAGES
): Promise<OcrHealthStatus> {
    const errors: string[] = [];
    const langMap: Record<string, boolean> = {};
    const missingLanguages: string[] = [];

    try {
        await import('tesseract.js');
    } catch (err: any) {
        errors.push(`tesseract.js unavailable: ${err?.message || 'import failed'}`);
    }

    try {
        await import('pdfjs-dist/legacy/build/pdf.mjs');
        await import('@napi-rs/canvas');
    } catch (err: any) {
        errors.push(`PDF rasterizer unavailable: ${err?.message || 'import failed'}`);
    }

    for (const lang of languages) {
        const file = resolveLanguageTrainedDataFile(lang);
        const present = Boolean(file);
        langMap[lang] = present;
        if (!present) {
            missingLanguages.push(lang);
            errors.push(`Missing OCR language data: '${lang}'`);
        }
    }

    return {
        available: errors.length === 0,
        engine: 'tesseract.js',
        pdfRenderer: 'pdfjs-dist+@napi-rs/canvas',
        languages: langMap,
        missingLanguages,
        errors,
    };
}

/**
 * Fallback scanner for minimal synthetic PDF fixtures that embed `/Subtype /Image`
 * streams without a full PDF cross-reference table.
 */
export function extractPdfPageImages(
    buf: Buffer,
    maxPages = MAX_OCR_PAGES
): OcrPageImage[] {
    const rawLatin = buf.toString('latin1');
    const images: OcrPageImage[] = [];

    const rotations: number[] = [];
    const rotateMatches = rawLatin.matchAll(/\/Rotate\s+(-?\d+)/g);
    for (const rm of rotateMatches) {
        const deg = Number(rm[1]);
        if (Number.isFinite(deg)) rotations.push(deg);
    }

    const objMatches = rawLatin.matchAll(
        /(\d+\s+\d+\s+obj[\s\S]*?\/Subtype\s*\/Image[\s\S]*?stream\r?\n)([\s\S]*?)(\r?\nendstream)/g
    );

    for (const m of objMatches) {
        if (images.length >= maxPages) break;
        const header = m[1];
        const streamBody = m[2];
        const streamStart = (m.index ?? 0) + header.length;
        const imageBytes = buf.subarray(streamStart, streamStart + streamBody.length);

        if (imageBytes.length === 0 || imageBytes.length > MAX_OCR_IMAGE_BYTES) {
            continue;
        }

        const isJpeg =
            /\/DCTDecode\b/.test(header) ||
            (imageBytes.length >= 2 && imageBytes[0] === 0xff && imageBytes[1] === 0xd8);
        const isPng =
            imageBytes.length >= 4 &&
            imageBytes[0] === 0x89 &&
            imageBytes[1] === 0x50 &&
            imageBytes[2] === 0x4e &&
            imageBytes[3] === 0x47;

        const pageNumber = images.length + 1;
        images.push({
            pageNumber,
            mimeType: isJpeg ? 'image/jpeg' : isPng ? 'image/png' : 'application/octet-stream',
            imageBuffer: Buffer.from(imageBytes),
            rotationDegrees: rotations[pageNumber - 1],
        });
    }

    return images;
}

/**
 * Renders PDF pages into PNG images using `pdfjs-dist` and `@napi-rs/canvas`,
 * honoring page rotation and bounding resolution/page count.
 * Falls back to `extractPdfPageImages` only for minimal synthetic PDF streams.
 */
export async function renderPdfPagesForOcr(
    buf: Buffer,
    maxPages = MAX_OCR_PAGES
): Promise<OcrPageImage[]> {
    try {
        // Node 20 compatibility: pdfjs-dist v6 uses ES2024 Promise.withResolvers
        if (typeof (Promise as any).withResolvers !== 'function') {
            (Promise as any).withResolvers = function withResolvers<T>() {
                let resolve!: (value: T | PromiseLike<T>) => void;
                let reject!: (reason?: unknown) => void;
                const promise = new Promise<T>((res, rej) => {
                    resolve = res;
                    reject = rej;
                });
                return { promise, resolve, reject };
            };
        }
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const { createCanvas } = await import('@napi-rs/canvas');

        class NodeNapiCanvasFactory {
            create(width: number, height: number) {
                const canvas = createCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)));
                return { canvas, context: canvas.getContext('2d') };
            }
            reset(canvasAndContext: { canvas: any }, width: number, height: number) {
                canvasAndContext.canvas.width = Math.max(1, Math.ceil(width));
                canvasAndContext.canvas.height = Math.max(1, Math.ceil(height));
            }
            destroy(canvasAndContext: { canvas: any }) {
                canvasAndContext.canvas.width = 0;
                canvasAndContext.canvas.height = 0;
            }
            getNoAlphaContext(canvas: any) {
                return canvas.getContext('2d', { alpha: false });
            }
        }

        const loadingTask = pdfjs.getDocument({
            data: new Uint8Array(buf),
            CanvasFactory: NodeNapiCanvasFactory as any,
            useSystemFonts: true,
            disableFontFace: true,
            verbosity: 0,
        });

        const pdfDoc = await loadingTask.promise;
        const totalPages = Math.min(pdfDoc.numPages, maxPages);
        const rendered: OcrPageImage[] = [];

        for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
            const page = await pdfDoc.getPage(pageNum);
            const baseViewport = page.getViewport({ scale: 1.0 });
            const maxDim = Math.max(baseViewport.width, baseViewport.height, 1);
            const scale = Math.min(DEFAULT_RENDER_SCALE, MAX_RENDER_DIMENSION_PX / maxDim);
            const viewport = page.getViewport({ scale });

            const width = Math.max(1, Math.ceil(viewport.width));
            const height = Math.max(1, Math.ceil(viewport.height));
            const canvas = createCanvas(width, height);
            const ctx = canvas.getContext('2d');

            // Paint solid white background so transparent/scanned layers remain crisp
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);

            await page.render({
                canvas: canvas as any,
                canvasContext: ctx as any,
                viewport,
            }).promise;

            const pngBuffer = canvas.toBuffer('image/png');
            if (pngBuffer.length <= MAX_OCR_IMAGE_BYTES) {
                rendered.push({
                    pageNumber: pageNum,
                    mimeType: 'image/png',
                    imageBuffer: pngBuffer,
                    rotationDegrees: page.rotate,
                });
            }
            page.cleanup();
        }

        await loadingTask.destroy();
        if (rendered.length > 0) {
            return rendered;
        }
    } catch {
        // Fallback to raw embedded image extraction for minimal/incomplete PDF fixtures
    }

    return extractPdfPageImages(buf, maxPages);
}

/**
 * Operational OCR provider backed by `tesseract.js` and local `@tesseract.js-data/*`
 * traineddata packages (`eng` + `tam`), requiring zero external network calls.
 */
export class TesseractOcrProvider implements OcrProvider {
    readonly name = 'tesseract.js';

    async recognizePage(page: OcrPageImage, options: OcrOptions = {}): Promise<OcrPageResult> {
        const languages = options.languages?.length ? options.languages : DEFAULT_OCR_LANGUAGES;
        const langs = languages.join('+');
        const timeoutMs = options.timeoutMs ?? DEFAULT_OCR_PAGE_TIMEOUT_MS;

        let langPath: string;
        try {
            langPath = resolveOcrLanguageDir(languages);
        } catch (err: any) {
            return {
                pageNumber: page.pageNumber,
                status: 'unreadable',
                text: '',
                confidence: null,
                error: err?.message || 'OCR language data unavailable.',
            };
        }

        let worker: any = null;
        let timer: NodeJS.Timeout | undefined;
        try {
            const { createWorker } = await import('tesseract.js');
            worker = await createWorker(langs, 1, {
                langPath,
                cacheMethod: 'none',
                gzip: true,
                logger: () => {},
            });

            const recognizePromise = worker.recognize(page.imageBuffer);
            const res = await Promise.race([
                recognizePromise,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () => reject(new Error(`OCR timed out after ${timeoutMs}ms`)),
                        timeoutMs
                    );
                }),
            ]);

            const text = typeof res?.data?.text === 'string' ? res.data.text.trim() : '';
            const confidence =
                typeof res?.data?.confidence === 'number' && Number.isFinite(res.data.confidence)
                    ? res.data.confidence
                    : null;

            if (!text) {
                return {
                    pageNumber: page.pageNumber,
                    status: 'unreadable',
                    text: '',
                    confidence,
                    error: 'OCR extracted no readable text from scanned page.',
                };
            }

            return {
                pageNumber: page.pageNumber,
                status: 'ocr_completed',
                text,
                confidence,
            };
        } catch (err: any) {
            return {
                pageNumber: page.pageNumber,
                status: 'unreadable',
                text: '',
                confidence: null,
                error: err?.message || 'OCR page recognition failed.',
            };
        } finally {
            if (timer) clearTimeout(timer);
            if (worker && typeof worker.terminate === 'function') {
                await worker.terminate().catch(() => {});
            }
        }
    }
}
