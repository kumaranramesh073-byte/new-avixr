/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11: Authenticated Document Ingestion Routes
   Mounted at /api/documents behind `requireAuth`.
   Supports upload, list, metadata/status lookup, signed private download,
   retry failed processing, and deletion.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import {
    DEFAULT_MAX_DOCUMENT_BYTES,
    DocumentAuditLogger,
    DocumentEmbeddingService,
    DocumentIngestionService,
    OpenAICompatibleEmbeddingProvider,
    SemanticRetrievalService,
    StructuredDocumentError,
    SupabaseDocumentAuditSink,
    SupabaseDocumentMetadataStore,
    SupabasePgvectorStore,
    SupabasePrivateStorageAdapter,
    checkOcrHealth,
    type DocumentErrorCode,
    type DocumentTenantContext,
} from '../services/documentIngestion/index.js';

function mapDocErrorStatus(code: DocumentErrorCode): number {
    switch (code) {
        case 'UNAUTHORIZED':
            return 401;
        case 'CROSS_TENANT_DENIED':
            return 403;
        case 'NOT_FOUND':
            return 404;
        case 'FILE_TOO_LARGE':
            return 413;
        case 'UNSUPPORTED_FORMAT':
            return 415;
        case 'VALIDATION_FAILED':
        case 'CORRUPTED_OR_ENCRYPTED':
        case 'ZIP_BOMB_DETECTED':
            return 400;
        case 'EMBEDDING_UNAVAILABLE':
            return 503;
        case 'EMBEDDING_FAILED':
        case 'PROCESSING_FAILED':
        case 'STORAGE_FAILED':
        default:
            return 500;
    }
}

function handleDocError(res: Response, err: unknown): void {
    if (err instanceof StructuredDocumentError) {
        res.status(mapDocErrorStatus(err.code)).json({
            error: err.message,
            code: err.code,
            documentId: err.documentId,
        });
        return;
    }
    const msg = err instanceof Error ? err.message : 'Unexpected document ingestion error.';
    res.status(500).json({ error: msg, code: 'INTERNAL_ERROR' });
}

function extractDocTenant(req: Request): DocumentTenantContext {
    if (!req.organizationId || !req.userId) {
        throw new StructuredDocumentError(
            'UNAUTHORIZED',
            'Authenticated userId and organizationId are required.'
        );
    }
    return {
        organizationId: req.organizationId,
        userId: req.userId,
        role: req.userRole ?? 'user',
    };
}

export function createDefaultDocumentIngestionService(): DocumentIngestionService {
    return new DocumentIngestionService({
        store: new SupabaseDocumentMetadataStore(),
        storage: new SupabasePrivateStorageAdapter(),
        auditLogger: new DocumentAuditLogger(new SupabaseDocumentAuditSink()),
    });
}

export interface DocumentRouterRagDependencies {
    embeddingService?: DocumentEmbeddingService;
    retrievalService?: SemanticRetrievalService;
}

export function createDefaultRagDependencies(): Required<DocumentRouterRagDependencies> {
    const store = new SupabaseDocumentMetadataStore();
    const storage = new SupabasePrivateStorageAdapter();
    const vectorStore = new SupabasePgvectorStore();
    const embeddingProvider = new OpenAICompatibleEmbeddingProvider();
    const auditLogger = new DocumentAuditLogger(new SupabaseDocumentAuditSink());

    return {
        embeddingService: new DocumentEmbeddingService({
            store,
            storage,
            vectorStore,
            embeddingProvider,
            auditLogger,
        }),
        retrievalService: new SemanticRetrievalService({
            vectorStore,
            embeddingProvider,
            auditLogger,
        }),
    };
}

export function createDocumentsRouter(
    injectedService?: DocumentIngestionService,
    maxBytes = DEFAULT_MAX_DOCUMENT_BYTES,
    ragDeps?: DocumentRouterRagDependencies
): Router {
    const router = Router();
    const service = injectedService ?? createDefaultDocumentIngestionService();
    const defaultRag = !ragDeps?.embeddingService || !ragDeps?.retrievalService
        ? createDefaultRagDependencies()
        : null;
    const embeddingService = ragDeps?.embeddingService ?? defaultRag!.embeddingService;
    const retrievalService = ragDeps?.retrievalService ?? defaultRag!.retrievalService;
    const upload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: maxBytes, files: 1 },
    });

    // POST /api/documents/upload
    router.post('/upload', (req: Request, res: Response) => {
        upload.single('file')(req, res, async (multerErr: any) => {
            if (multerErr) {
                const code: DocumentErrorCode =
                    multerErr.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : 'VALIDATION_FAILED';
                const status = mapDocErrorStatus(code);
                return res.status(status).json({
                    error:
                        code === 'FILE_TOO_LARGE'
                            ? `Document exceeds maximum allowed size of ${maxBytes} bytes.`
                            : multerErr.message || 'Invalid file upload.',
                    code,
                });
            }

            try {
                const tenant = extractDocTenant(req);
                if (!req.file) {
                    throw new StructuredDocumentError(
                        'VALIDATION_FAILED',
                        'No file provided under field "file".'
                    );
                }

                const result = await service.ingestDocument(
                    {
                        buffer: req.file.buffer,
                        originalFilename: req.file.originalname,
                        mimeType: req.file.mimetype,
                    },
                    tenant
                );

                return res.status(result.deduplicated ? 200 : 201).json({
                    document: result.document,
                    deduplicated: result.deduplicated,
                    sectionCount: result.document.sectionCount,
                    characterCount: result.document.characterCount,
                });
            } catch (err) {
                handleDocError(res, err);
            }
        });
    });

    // GET /api/documents/health/ocr — Report OCR engine & language readiness
    router.get('/health/ocr', async (req: Request, res: Response) => {
        try {
            extractDocTenant(req);
            const ocr = await checkOcrHealth();
            res.status(ocr.available ? 200 : 503).json({ ocr });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // GET /api/documents/health/embeddings — Report embedding provider readiness (no secrets)
    router.get('/health/embeddings', async (req: Request, res: Response) => {
        try {
            extractDocTenant(req);
            const embeddings = await embeddingService.checkHealth();
            res.status(embeddings.available ? 200 : 503).json({ embeddings });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // POST /api/documents/search — Tenant-isolated semantic search & optional RAG context assembly
    router.post('/search', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const body = req.body ?? {};
            const searchResult = await retrievalService.search(
                {
                    query: body.query,
                    topK: body.topK,
                    similarityThreshold: body.similarityThreshold,
                    documentIds: body.documentIds,
                },
                tenant
            );
            const assembledContext =
                body.assembleContext === true
                    ? retrievalService.assembleContext(searchResult.matches, {
                          maxContextChars: body.maxContextChars,
                          maxChunks: body.maxChunks,
                      })
                    : undefined;

            res.json({
                ...searchResult,
                ...(assembledContext ? { assembledContext } : {}),
            });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // GET /api/documents
    router.get('/', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const documents = await service.listDocuments(tenant);
            res.json({ documents, count: documents.length });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // GET /api/documents/:id
    router.get('/:id', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const document = await service.getDocument(String(req.params.id), tenant);
            res.json({ document });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // GET /api/documents/:id/download
    router.get('/:id/download', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const signedUrl = await service.createSignedDownloadUrl(
                String(req.params.id),
                tenant,
                60
            );
            res.json({ signedUrl, expiresInSeconds: 60 });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // POST /api/documents/:id/retry
    router.post('/:id/retry', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const result = await service.retryProcessing(String(req.params.id), tenant);
            res.json({
                document: result.document,
                deduplicated: result.deduplicated,
            });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // GET /api/documents/:id/embeddings — Embedding status summary
    router.get('/:id/embeddings', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const status = await embeddingService.getEmbeddingStatus(
                String(req.params.id),
                tenant
            );
            res.json({ embedding: status });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // POST /api/documents/:id/embeddings — Trigger or retry embedding generation
    router.post('/:id/embeddings', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const result = await embeddingService.embedDocument(String(req.params.id), tenant, {
                force: req.body?.force === true,
            });
            res.json({
                document: result.document,
                chunkCount: result.chunkCount,
                embeddingModel: result.embeddingModel,
                embeddingDimensions: result.embeddingDimensions,
                deduplicated: result.deduplicated,
                truncated: result.truncated,
            });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // GET /api/documents/:id/chunks — Chunk source references & metadata
    router.get('/:id/chunks', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const documentId = String(req.params.id);
            const chunks = await embeddingService.getDocumentChunks(documentId, tenant);
            res.json({
                documentId,
                chunks: chunks.map((c) => ({
                    chunkId: c.chunkId,
                    chunkIndex: c.chunkIndex,
                    tokenEstimate: c.tokenEstimate,
                    pageNumber: c.pageNumber,
                    sectionReference: c.sectionReference,
                    sourceMetadata: c.sourceMetadata,
                    embeddingModel: c.embeddingModel,
                    documentVersion: c.documentVersion,
                })),
                count: chunks.length,
            });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    // DELETE /api/documents/:id
    router.delete('/:id', async (req: Request, res: Response) => {
        try {
            const tenant = extractDocTenant(req);
            const documentId = String(req.params.id);
            if (ragDeps?.embeddingService) {
                await ragDeps.embeddingService.deleteDocumentEmbeddings(documentId, tenant);
            }
            const deleted = await service.deleteDocument(documentId, tenant);
            res.json({ deleted });
        } catch (err) {
            handleDocError(res, err);
        }
    });

    return router;
}

export const documentsRouter = createDocumentsRouter();
