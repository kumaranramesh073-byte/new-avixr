import { useEffect, useState } from 'react';
import {
    Download,
    ExternalLink,
    FileSpreadsheet,
    FolderOpen,
    Loader2,
    Lock,
    RefreshCw,
    Trash2,
    Upload,
} from 'lucide-react';
import { useToastStore } from '../store/toastStore';
import {
    deleteUploadedFileApi,
    disconnectGoogleIntegrationApi,
    getGoogleIntegrationsStatusApi,
    getUploadedFileSignedUrlApi,
    listGoogleDriveFilesApi,
    listGoogleSpreadsheetsApi,
    listUploadedFilesApi,
    startGoogleOAuthApi,
    uploadCustomerFileApi,
    type GoogleIntegrationStatusItem,
    type GoogleProvider,
    type UploadedFileItem,
} from '../api/client';

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function PrivateDataPanel() {
    const addToast = useToastStore((s) => s.addToast);
    const [files, setFiles] = useState<UploadedFileItem[]>([]);
    const [loadingFiles, setLoadingFiles] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);

    const [googleStatuses, setGoogleStatuses] = useState<GoogleIntegrationStatusItem[]>([]);
    const [loadingGoogle, setLoadingGoogle] = useState(false);
    const [googleBusy, setGoogleBusy] = useState<GoogleProvider | null>(null);
    const [driveFiles, setDriveFiles] = useState<Array<{ id: string; name: string; mimeType: string; modifiedTime?: string }>>([]);
    const [spreadsheets, setSpreadsheets] = useState<Array<{ id: string; name: string; modifiedTime?: string }>>([]);

    const loadAll = async () => {
        setLoadingFiles(true);
        setLoadingGoogle(true);
        setUploadError(null);
        try {
            const [filesRes, googleRes] = await Promise.allSettled([
                listUploadedFilesApi(),
                getGoogleIntegrationsStatusApi(),
            ]);
            if (filesRes.status === 'fulfilled') {
                setFiles(filesRes.value.files || []);
            }
            if (googleRes.status === 'fulfilled') {
                setGoogleStatuses(googleRes.value.integrations || []);
            }
        } finally {
            setLoadingFiles(false);
            setLoadingGoogle(false);
        }
    };

    useEffect(() => {
        void loadAll();
    }, []);

    const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const selected = e.target.files?.[0];
        e.target.value = '';
        if (!selected) return;

        setUploading(true);
        setUploadError(null);
        try {
            const res = await uploadCustomerFileApi(selected);
            setFiles((prev) => [res.file, ...prev]);
            addToast(`Uploaded "${res.file.fileName}" to private workspace`, 'success');
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'File upload failed';
            setUploadError(msg);
            addToast(msg, 'error');
        } finally {
            setUploading(false);
        }
    };

    const handleDownloadFile = async (file: UploadedFileItem) => {
        try {
            const res = await getUploadedFileSignedUrlApi(file.id);
            window.open(res.signedUrl, '_blank', 'noopener,noreferrer');
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Failed to generate download link', 'error');
        }
    };

    const handleDeleteFile = async (file: UploadedFileItem) => {
        try {
            await deleteUploadedFileApi(file.id);
            setFiles((prev) => prev.filter((f) => f.id !== file.id));
            addToast(`Removed "${file.fileName}"`, 'info');
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Failed to delete file', 'error');
        }
    };

    const handleConnectGoogle = async (provider: GoogleProvider) => {
        setGoogleBusy(provider);
        try {
            const res = await startGoogleOAuthApi(provider);
            if (res.authUrl) {
                window.open(res.authUrl, '_blank', 'noopener,noreferrer');
                addToast('Opened Google OAuth authorization window', 'info');
            }
        } catch (err) {
            addToast(
                err instanceof Error ? err.message : `${provider} OAuth is not configured on backend`,
                'warning'
            );
        } finally {
            setGoogleBusy(null);
        }
    };

    const handleLoadGoogleResources = async (provider: GoogleProvider) => {
        setGoogleBusy(provider);
        try {
            if (provider === 'google_drive') {
                const res = await listGoogleDriveFilesApi();
                setDriveFiles(res.files || []);
                addToast(`Loaded ${(res.files || []).length} Google Drive file(s)`, 'success');
            } else {
                const res = await listGoogleSpreadsheetsApi();
                setSpreadsheets(res.spreadsheets || []);
                addToast(`Loaded ${(res.spreadsheets || []).length} Google Sheet(s)`, 'success');
            }
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Unable to fetch Google workspace files', 'error');
        } finally {
            setGoogleBusy(null);
        }
    };

    const handleDisconnectGoogle = async (provider: GoogleProvider) => {
        setGoogleBusy(provider);
        try {
            await disconnectGoogleIntegrationApi(provider);
            setGoogleStatuses((prev) =>
                prev.map((item) =>
                    item.provider === provider ? { ...item, status: 'disconnected', accountEmail: null } : item
                )
            );
            addToast(`Disconnected ${provider.replace('_', ' ')}`, 'info');
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Disconnect failed', 'error');
        } finally {
            setGoogleBusy(null);
        }
    };

    return (
        <section style={{ marginTop: 32 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 12 }}>
                <div>
                    <h3 style={{ fontSize: 18, fontWeight: 700, color: 'var(--qs-gray-900)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Lock size={16} color="var(--qs-blue)" /> Private Customer Data &amp; Google Workspace
                    </h3>
                    <p style={{ fontSize: 13, color: 'var(--qs-gray-500)', margin: '4px 0 0' }}>
                        Upload tenant-isolated CSV, Excel, PDF, or text files and inspect consent-gated Google Drive / Sheets access.
                    </p>
                </div>
                <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void loadAll()}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '6px 12px' }}
                >
                    <RefreshCw size={13} /> Refresh
                </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20 }}>
                {/* Private File Uploads */}
                <div className="card" style={{ padding: 20 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                        <div>
                            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--qs-gray-900)' }}>Private Document Uploads</div>
                            <div style={{ fontSize: 12, color: 'var(--qs-gray-500)' }}>Stored per organization in private Supabase storage</div>
                        </div>
                        <label
                            className="btn btn-primary"
                            style={{ cursor: uploading ? 'not-allowed' : 'pointer', padding: '7px 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        >
                            {uploading ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                            {uploading ? 'Uploading...' : 'Upload File'}
                            <input
                                type="file"
                                accept=".pdf,.csv,.xlsx,.xls,.txt,.md,.json,.docx"
                                onChange={handleFileUpload}
                                disabled={uploading}
                                style={{ display: 'none' }}
                            />
                        </label>
                    </div>

                    {uploadError && (
                        <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: 12 }}>
                            {uploadError}
                        </div>
                    )}

                    {loadingFiles ? (
                        <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: 'var(--qs-gray-500)' }}>Loading uploaded files...</div>
                    ) : files.length === 0 ? (
                        <div style={{ padding: 20, borderRadius: 8, border: '1px dashed var(--qs-gray-200)', textAlign: 'center', fontSize: 12, color: 'var(--qs-gray-500)' }}>
                            No private files uploaded yet. Upload CSV, Excel, or PDF reports to ground simulations.
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {files.map((f) => (
                                <div
                                    key={f.id}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        padding: '10px 12px',
                                        borderRadius: 8,
                                        background: 'var(--qs-gray-50)',
                                        border: '1px solid var(--qs-gray-100)',
                                        gap: 10,
                                    }}
                                >
                                    <div style={{ minWidth: 0, flex: 1 }}>
                                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--qs-gray-900)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {f.fileName}
                                        </div>
                                        <div style={{ fontSize: 11, color: 'var(--qs-gray-500)' }}>
                                            {formatBytes(f.fileSizeBytes)} · {f.parsedStatus} · {new Date(f.createdAt).toLocaleDateString()}
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        <button
                                            type="button"
                                            className="btn btn-secondary"
                                            style={{ padding: '4px 8px', fontSize: 11 }}
                                            onClick={() => void handleDownloadFile(f)}
                                            aria-label={`Download ${f.fileName}`}
                                        >
                                            <Download size={12} />
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn-secondary"
                                            style={{ padding: '4px 8px', fontSize: 11, color: 'var(--qs-red)' }}
                                            onClick={() => void handleDeleteFile(f)}
                                            aria-label={`Delete ${f.fileName}`}
                                        >
                                            <Trash2 size={12} />
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* Google Drive & Google Sheets */}
                <div className="card" style={{ padding: 20 }}>
                    <div style={{ marginBottom: 14 }}>
                        <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--qs-gray-900)' }}>Google Workspace OAuth Connectors</div>
                        <div style={{ fontSize: 12, color: 'var(--qs-gray-500)' }}>Read-only Drive &amp; Sheets access governed by customer consent toggles</div>
                    </div>

                    {loadingGoogle ? (
                        <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: 'var(--qs-gray-500)' }}>Checking Google OAuth configuration...</div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {(['google_drive', 'google_sheets'] as GoogleProvider[]).map((provider) => {
                                const info = googleStatuses.find((s) => s.provider === provider);
                                const status = info?.status || 'not_configured';
                                const isConnected = status === 'connected';
                                const Icon = provider === 'google_drive' ? FolderOpen : FileSpreadsheet;
                                const label = provider === 'google_drive' ? 'Google Drive' : 'Google Sheets';

                                return (
                                    <div
                                        key={provider}
                                        style={{
                                            padding: '12px 14px',
                                            borderRadius: 10,
                                            border: '1px solid var(--qs-gray-200)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 10,
                                            flexWrap: 'wrap',
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                            <div style={{ width: 34, height: 34, borderRadius: 8, background: 'var(--qs-blue-light)', color: 'var(--qs-blue)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                <Icon size={16} />
                                            </div>
                                            <div>
                                                <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
                                                <div style={{ fontSize: 11, color: 'var(--qs-gray-500)' }}>
                                                    Status: <strong>{status}</strong>
                                                    {info?.accountEmail ? ` · ${info.accountEmail}` : ''}
                                                </div>
                                            </div>
                                        </div>
                                        <div style={{ display: 'flex', gap: 6 }}>
                                            {isConnected ? (
                                                <>
                                                    <button
                                                        type="button"
                                                        className="btn btn-secondary"
                                                        style={{ fontSize: 11, padding: '5px 10px' }}
                                                        disabled={googleBusy === provider}
                                                        onClick={() => void handleLoadGoogleResources(provider)}
                                                    >
                                                        Browse
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn-secondary"
                                                        style={{ fontSize: 11, padding: '5px 10px', color: 'var(--qs-red)' }}
                                                        disabled={googleBusy === provider}
                                                        onClick={() => void handleDisconnectGoogle(provider)}
                                                    >
                                                        Disconnect
                                                    </button>
                                                </>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary"
                                                    style={{ fontSize: 11, padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                                    disabled={googleBusy === provider || status === 'not_configured'}
                                                    title={status === 'not_configured' ? 'Requires GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET on backend' : undefined}
                                                    onClick={() => void handleConnectGoogle(provider)}
                                                >
                                                    <ExternalLink size={11} />
                                                    {status === 'not_configured' ? 'OAuth Credentials Needed' : 'Connect'}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    {(driveFiles.length > 0 || spreadsheets.length > 0) && (
                        <div style={{ marginTop: 12, fontSize: 12, color: 'var(--qs-gray-600)' }}>
                            {driveFiles.length > 0 && <div>Drive files loaded: {driveFiles.map((d) => d.name).join(', ')}</div>}
                            {spreadsheets.length > 0 && <div>Spreadsheets loaded: {spreadsheets.map((s) => s.name).join(', ')}</div>}
                        </div>
                    )}
                </div>
            </div>
        </section>
    );
}
