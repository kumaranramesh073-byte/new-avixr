import { useEffect, useState } from 'react';
import {
    AlertCircle,
    CheckCircle2,
    Download,
    Eye,
    FileSpreadsheet,
    HardDrive,
    Link2,
    Link2Off,
    RefreshCw,
    Trash2,
    Upload,
} from 'lucide-react';
import {
    deleteUploadedFileApi,
    disconnectGoogleIntegrationApi,
    getGoogleIntegrationsStatusApi,
    getUploadedFileSignedUrlApi,
    listGoogleDriveFilesApi,
    listGoogleSpreadsheetsApi,
    listUploadedFilesApi,
    readGoogleDriveFileApi,
    readGoogleSpreadsheetApi,
    selectGoogleResourcesApi,
    startGoogleOAuthApi,
    uploadCustomerFileApi,
    type GoogleIntegrationStatusItem,
    type GoogleProvider,
    type UploadedFileItem,
} from '../../api/client';
import { useToastStore } from '../../store/toastStore';

export function ConnectPrivateDataPanel() {
    const addToast = useToastStore((s) => s.addToast);

    // Uploads state
    const [files, setFiles] = useState<UploadedFileItem[]>([]);
    const [loadingFiles, setLoadingFiles] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [previewFile, setPreviewFile] = useState<UploadedFileItem | null>(null);

    // Google Drive & Sheets state
    const [googleStatuses, setGoogleStatuses] = useState<GoogleIntegrationStatusItem[]>([]);
    const [googleConfigured, setGoogleConfigured] = useState(false);
    const [googleBusy, setGoogleBusy] = useState<string | null>(null);
    const [driveFiles, setDriveFiles] = useState<Array<{ id: string; name: string; mimeType: string }>>([]);
    const [driveContent, setDriveContent] = useState<{ name: string; content: string } | null>(null);
    const [spreadsheets, setSpreadsheets] = useState<Array<{ id: string; name: string }>>([]);
    const [sheetRange, setSheetRange] = useState('');
    const [sheetPreview, setSheetPreview] = useState<{
        title: string;
        range: string;
        headers: string[];
        rows: unknown[][];
    } | null>(null);

    async function loadUploads() {
        setLoadingFiles(true);
        try {
            const res = await listUploadedFilesApi();
            setFiles(res.files || []);
        } catch (err: any) {
            setUploadError(err?.message || 'Failed to load uploaded files');
        } finally {
            setLoadingFiles(false);
        }
    }

    async function loadGoogleStatus() {
        try {
            const res = await getGoogleIntegrationsStatusApi();
            setGoogleConfigured(Boolean(res.configuredOnServer));
            setGoogleStatuses(res.integrations || []);
        } catch {
            // Non-blocking
        }
    }

    useEffect(() => {
        void loadUploads();
        void loadGoogleStatus();
    }, []);

    async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
        const selected = e.target.files?.[0];
        e.target.value = '';
        if (!selected) return;

        setUploading(true);
        setUploadError(null);
        try {
            const { file } = await uploadCustomerFileApi(selected);
            setFiles((prev) => [file, ...prev]);
            setPreviewFile(file);
            addToast(`Uploaded & parsed ${file.fileName} (${file.rowCount} rows)`, 'success');
        } catch (err: any) {
            const msg = err?.message || 'Upload failed';
            setUploadError(msg);
            addToast(msg, 'error');
        } finally {
            setUploading(false);
        }
    }

    async function handleDownload(file: UploadedFileItem) {
        try {
            const { signedUrl } = await getUploadedFileSignedUrlApi(file.id);
            window.open(signedUrl, '_blank', 'noopener,noreferrer');
        } catch (err: any) {
            addToast(err?.message || 'Failed to generate download link', 'error');
        }
    }

    async function handleDeleteFile(file: UploadedFileItem) {
        try {
            await deleteUploadedFileApi(file.id);
            setFiles((prev) => prev.filter((f) => f.id !== file.id));
            if (previewFile?.id === file.id) setPreviewFile(null);
            addToast(`Deleted ${file.fileName} from private storage`, 'info');
        } catch (err: any) {
            addToast(err?.message || 'Delete failed', 'error');
        }
    }

    async function handleConnectGoogle(provider: GoogleProvider) {
        setGoogleBusy(provider);
        try {
            const { authUrl } = await startGoogleOAuthApi(provider);
            window.location.href = authUrl;
        } catch (err: any) {
            addToast(err?.message || 'Failed to start Google OAuth', 'error');
            setGoogleBusy(null);
        }
    }

    async function handleDisconnectGoogle(provider: GoogleProvider) {
        setGoogleBusy(`disc-${provider}`);
        try {
            const res = await disconnectGoogleIntegrationApi(provider);
            addToast(res.message, 'info');
            if (provider === 'google_drive') {
                setDriveFiles([]);
                setDriveContent(null);
            } else {
                setSpreadsheets([]);
                setSheetPreview(null);
            }
            await loadGoogleStatus();
        } catch (err: any) {
            addToast(err?.message || 'Disconnect failed', 'error');
        } finally {
            setGoogleBusy(null);
        }
    }

    async function handleListDrive() {
        setGoogleBusy('list-drive');
        try {
            const res = await listGoogleDriveFilesApi();
            setDriveFiles(res.files || []);
        } catch (err: any) {
            addToast(err?.message || 'Failed to list Google Drive files', 'error');
        } finally {
            setGoogleBusy(null);
        }
    }

    async function handleAuthorizeAndReadDriveFile(file: { id: string; name: string; mimeType: string }) {
        setGoogleBusy(`read-${file.id}`);
        try {
            await selectGoogleResourcesApi('google_drive', [file]);
            const res = await readGoogleDriveFileApi(file.id);
            setDriveContent({ name: res.file.name, content: res.contentPreview });
            await loadGoogleStatus();
        } catch (err: any) {
            addToast(err?.message || 'Failed to read Drive file', 'error');
        } finally {
            setGoogleBusy(null);
        }
    }

    async function handleListSheets() {
        setGoogleBusy('list-sheets');
        try {
            const res = await listGoogleSpreadsheetsApi();
            setSpreadsheets(res.spreadsheets || []);
        } catch (err: any) {
            addToast(err?.message || 'Failed to list Google Spreadsheets', 'error');
        } finally {
            setGoogleBusy(null);
        }
    }

    async function handleAuthorizeAndReadSheet(sheet: { id: string; name: string }) {
        setGoogleBusy(`sheet-${sheet.id}`);
        try {
            await selectGoogleResourcesApi('google_sheets', [sheet]);
            const res = await readGoogleSpreadsheetApi(sheet.id, sheetRange || undefined);
            setSheetPreview({
                title: res.title,
                range: res.range,
                headers: res.headers,
                rows: res.rows,
            });
            await loadGoogleStatus();
        } catch (err: any) {
            addToast(err?.message || 'Failed to read Google Sheet', 'error');
        } finally {
            setGoogleBusy(null);
        }
    }

    return (
        <div className="space-y-6" style={{ marginTop: 28 }}>
            {/* 1. Private CSV & Excel Upload Pipeline */}
            <div className="glass-card" style={{ padding: 24 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
                    <div>
                        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <FileSpreadsheet size={18} /> Private Customer CSV &amp; Excel Uploads
                        </h3>
                        <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--qs-gray-500)' }}>
                            Validated server-side (.csv, .xlsx up to 10 MB) and stored in organization-isolated private Supabase Storage.
                        </p>
                    </div>
                    <label className="btn btn-primary" style={{ cursor: uploading ? 'wait' : 'pointer', gap: 6, padding: '8px 14px', fontSize: 13 }}>
                        <Upload size={14} />
                        {uploading ? 'Uploading & Parsing...' : 'Upload CSV / Excel'}
                        <input
                            type="file"
                            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                            onChange={handleFileUpload}
                            disabled={uploading}
                            style={{ display: 'none' }}
                        />
                    </label>
                </div>

                {uploadError && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderRadius: 8, background: '#fef2f2', color: '#b91c1c', fontSize: 12, marginBottom: 12 }}>
                        <AlertCircle size={15} />
                        <span>{uploadError}</span>
                    </div>
                )}

                {loadingFiles ? (
                    <div style={{ fontSize: 13, color: 'var(--qs-gray-500)' }}>Loading uploaded files...</div>
                ) : files.length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--qs-gray-500)', padding: '12px 0' }}>
                        No CSV or Excel files uploaded for this organization yet.
                    </div>
                ) : (
                    <div style={{ display: 'grid', gap: 10 }}>
                        {files.map((f) => (
                            <div
                                key={f.id}
                                style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    flexWrap: 'wrap',
                                    gap: 10,
                                    padding: '12px 14px',
                                    borderRadius: 10,
                                    border: '1px solid var(--qs-gray-200)',
                                    background: 'var(--qs-gray-50)',
                                }}
                            >
                                <div>
                                    <div style={{ fontSize: 13, fontWeight: 600 }}>{f.fileName}</div>
                                    <div style={{ fontSize: 11, color: 'var(--qs-gray-500)' }}>
                                        {(f.fileSizeBytes / 1024).toFixed(1)} KB · {f.columns.length} columns · {f.rowCount} rows · {f.parsedStatus}
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: 8 }}>
                                    <button onClick={() => setPreviewFile(f)} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: 12, gap: 4 }}>
                                        <Eye size={13} /> Preview
                                    </button>
                                    <button onClick={() => handleDownload(f)} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: 12, gap: 4 }}>
                                        <Download size={13} /> Signed URL
                                    </button>
                                    <button onClick={() => handleDeleteFile(f)} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: 12, color: 'var(--qs-red)', gap: 4 }}>
                                        <Trash2 size={13} /> Delete
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {previewFile && (
                    <div style={{ marginTop: 16, padding: 14, borderRadius: 10, border: '1px solid var(--qs-gray-200)', background: '#fff' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                            <strong style={{ fontSize: 13 }}>
                                Preview: {previewFile.fileName} ({previewFile.previewRows.length} of {previewFile.rowCount} rows)
                            </strong>
                            <button onClick={() => setPreviewFile(null)} className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: 11 }}>
                                Close
                            </button>
                        </div>
                        <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                <thead>
                                    <tr>
                                        {previewFile.columns.map((col) => (
                                            <th key={col} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--qs-gray-200)', background: 'var(--qs-gray-50)' }}>
                                                {col}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {previewFile.previewRows.slice(0, 10).map((row, idx) => (
                                        <tr key={idx}>
                                            {previewFile.columns.map((col) => (
                                                <td key={col} style={{ padding: '6px 8px', borderBottom: '1px solid var(--qs-gray-100)' }}>
                                                    {String(row[col] ?? '')}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </div>

            {/* 2. Genuine Google Drive & Google Sheets OAuth 2.0 Integrations */}
            <div className="glass-card" style={{ padding: 24 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                    <div>
                        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <HardDrive size={18} /> Google Drive &amp; Google Sheets (OAuth 2.0)
                        </h3>
                        <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--qs-gray-500)' }}>
                            Least-privilege read-only scopes (`drive.readonly`, `spreadsheets.readonly`) with AES-256-GCM encrypted token storage and instant revocation.
                        </p>
                    </div>
                    <button onClick={() => void loadGoogleStatus()} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: 12, gap: 4 }}>
                        <RefreshCw size={13} /> Refresh
                    </button>
                </div>

                {!googleConfigured && (
                    <div style={{ padding: '10px 12px', borderRadius: 8, background: '#fffbeb', color: '#92400e', fontSize: 12, marginBottom: 14 }}>
                        Google OAuth credentials (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`) are not configured on the backend server. Connections cannot be simulated.
                    </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
                    {googleStatuses.map((item) => (
                        <div key={item.provider} style={{ border: '1px solid var(--qs-gray-200)', borderRadius: 10, padding: 16, background: 'var(--qs-gray-50)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                <strong style={{ fontSize: 14 }}>
                                    {item.provider === 'google_drive' ? 'Google Drive' : 'Google Sheets'}
                                </strong>
                                <span className={`badge ${item.status === 'connected' ? 'badge-success' : item.status === 'revoked' || item.status === 'error' ? 'badge-danger' : 'badge-warning'}`}>
                                    {item.status}
                                </span>
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--qs-gray-600)', marginBottom: 10 }}>
                                {item.accountEmail ? `Account: ${item.accountEmail}` : 'No Google account connected'}
                                {item.lastError && <div style={{ color: '#b91c1c', marginTop: 4 }}>{item.lastError}</div>}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                <button
                                    onClick={() => handleConnectGoogle(item.provider)}
                                    disabled={!item.configuredOnServer || googleBusy === item.provider}
                                    className="btn btn-primary"
                                    style={{ padding: '6px 12px', fontSize: 12, gap: 4 }}
                                >
                                    <Link2 size={13} />
                                    {item.status === 'connected' ? 'Reconnect' : 'Connect Google'}
                                </button>
                                {(item.status === 'connected' || item.status === 'error') && (
                                    <button
                                        onClick={() => handleDisconnectGoogle(item.provider)}
                                        disabled={googleBusy === `disc-${item.provider}`}
                                        className="btn btn-secondary"
                                        style={{ padding: '6px 12px', fontSize: 12, color: 'var(--qs-red)', gap: 4 }}
                                    >
                                        <Link2Off size={13} /> Disconnect &amp; Revoke
                                    </button>
                                )}
                                {item.status === 'connected' && item.provider === 'google_drive' && (
                                    <button onClick={handleListDrive} disabled={googleBusy === 'list-drive'} className="btn btn-secondary" style={{ padding: '6px 12px', fontSize: 12 }}>
                                        List Drive Files
                                    </button>
                                )}
                                {item.status === 'connected' && item.provider === 'google_sheets' && (
                                    <button onClick={handleListSheets} disabled={googleBusy === 'list-sheets'} className="btn btn-secondary" style={{ padding: '6px 12px', fontSize: 12 }}>
                                        List Spreadsheets
                                    </button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>

                {driveFiles.length > 0 && (
                    <div style={{ marginTop: 14, padding: 12, borderRadius: 8, border: '1px solid var(--qs-gray-200)', background: '#fff' }}>
                        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Authorized Google Drive Files</div>
                        <div style={{ display: 'grid', gap: 6 }}>
                            {driveFiles.map((df) => (
                                <div key={df.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                                    <span>{df.name} ({df.mimeType})</span>
                                    <button onClick={() => handleAuthorizeAndReadDriveFile(df)} className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: 11 }}>
                                        Authorize &amp; Read
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {driveContent && (
                    <div style={{ marginTop: 12, padding: 12, borderRadius: 8, border: '1px solid var(--qs-gray-200)', background: '#fff', fontSize: 12 }}>
                        <div style={{ fontWeight: 600, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <CheckCircle2 size={14} color="#16a34a" /> Drive File Content: {driveContent.name}
                        </div>
                        <pre style={{ margin: 0, maxHeight: 180, overflow: 'auto', fontSize: 11 }}>{driveContent.content}</pre>
                    </div>
                )}

                {spreadsheets.length > 0 && (
                    <div style={{ marginTop: 14, padding: 12, borderRadius: 8, border: '1px solid var(--qs-gray-200)', background: '#fff' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 10 }}>
                            <span style={{ fontSize: 12, fontWeight: 600 }}>Authorized Google Spreadsheets</span>
                            <input
                                type="text"
                                value={sheetRange}
                                onChange={(e) => setSheetRange(e.target.value)}
                                placeholder="Optional range e.g. Sheet1!A1:D20"
                                className="input-modern"
                                style={{ padding: '4px 8px', fontSize: 12, width: 220 }}
                            />
                        </div>
                        <div style={{ display: 'grid', gap: 6 }}>
                            {spreadsheets.map((sp) => (
                                <div key={sp.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                                    <span>{sp.name}</span>
                                    <button onClick={() => handleAuthorizeAndReadSheet(sp)} className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: 11 }}>
                                        Authorize &amp; Read Range
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {sheetPreview && (
                    <div style={{ marginTop: 12, padding: 12, borderRadius: 8, border: '1px solid var(--qs-gray-200)', background: '#fff', fontSize: 12 }}>
                        <div style={{ fontWeight: 600, marginBottom: 6 }}>
                            {sheetPreview.title} — {sheetPreview.range} ({sheetPreview.rows.length} rows)
                        </div>
                        <pre style={{ margin: 0, maxHeight: 180, overflow: 'auto', fontSize: 11 }}>
                            {JSON.stringify({ headers: sheetPreview.headers, rows: sheetPreview.rows.slice(0, 15) }, null, 2)}
                        </pre>
                    </div>
                )}
            </div>
        </div>
    );
}
