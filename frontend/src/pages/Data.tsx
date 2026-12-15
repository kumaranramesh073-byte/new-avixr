import { useState, useMemo, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Database,
    Activity,
    RefreshCw,
    Filter,
    Search,
    X,
    Check,
    AlertCircle,
    Info,
    Plus,
    Trash2,
    Play,
    ShieldCheck,
} from 'lucide-react';
import { DATA_SOURCES as INITIAL_SOURCES } from '../data/constants';
import type {
    ConnectorCatalogEntry,
    ConnectorQueryResult,
    DataSource,
} from '../types';
import { useToastStore } from '../store/toastStore';
import {
    fetchDataSourceCatalog,
    fetchDataSources,
    createDataSource,
    testDataSource,
    queryDataSource,
    deleteDataSource,
} from '../api/client';
import { ConnectPrivateDataPanel } from '../components/data/ConnectPrivateDataPanel';

function statusBadgeClass(status: DataSource['status']): string {
    if (status === 'Connected') return 'badge-success';
    if (status === 'Authentication Failed' || status === 'Connection Failed' || status === 'Error') {
        return 'badge-danger';
    }
    if (status === 'Syncing') return 'badge-info';
    return 'badge-warning';
}

export default function Data() {
    const [sources, setSources] = useState<DataSource[]>(INITIAL_SOURCES);
    const [catalog, setCatalog] = useState<ConnectorCatalogEntry[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [filterStatus, setFilterStatus] = useState<'All' | 'Connected' | 'Not Configured' | 'Failed'>('All');
    const [showAddModal, setShowAddModal] = useState(false);
    const [selectedCatalogType, setSelectedCatalogType] = useState('snowflake');
    const [selectedSource, setSelectedSource] = useState<DataSource | null>(null);
    const [showFilterDrop, setShowFilterDrop] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [isTestingId, setIsTestingId] = useState<string | null>(null);
    const [liveQueryText, setLiveQueryText] = useState('');
    const [isQuerying, setIsQuerying] = useState(false);
    const [queryResult, setQueryResult] = useState<ConnectorQueryResult | null>(null);

    const addToast = useToastStore((state) => state.addToast);

    const reloadSources = async () => {
        const rows = await fetchDataSources();
        if (Array.isArray(rows) && rows.length > 0) {
            setSources(rows as unknown as DataSource[]);
        }
    };

    useEffect(() => {
        reloadSources().catch(() => { /* preserve unconfigured catalog */ });
        fetchDataSourceCatalog()
            .then((entries) => {
                if (Array.isArray(entries)) setCatalog(entries);
            })
            .catch(() => {});
    }, []);

    const activeCatalogEntry = useMemo(
        () => catalog.find(c => c.type === selectedCatalogType) || catalog[0] || null,
        [catalog, selectedCatalogType]
    );

    const filteredSources = useMemo(() => {
        return sources.filter(s => {
            const matchesSearch =
                s.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                s.type.toLowerCase().includes(searchQuery.toLowerCase());
            const isFailed =
                s.status === 'Authentication Failed' ||
                s.status === 'Connection Failed' ||
                s.status === 'Error';
            const matchesFilter =
                filterStatus === 'All' ||
                (filterStatus === 'Connected' && s.status === 'Connected') ||
                (filterStatus === 'Not Configured' && (s.status === 'Not Configured' || s.status === 'Not Connected' || s.status === 'Disconnected')) ||
                (filterStatus === 'Failed' && isFailed);
            return matchesSearch && matchesFilter;
        });
    }, [sources, searchQuery, filterStatus]);

    const openConfigureModal = (ds?: DataSource) => {
        if (ds?.sourceType) {
            setSelectedCatalogType(ds.sourceType);
        }
        setShowAddModal(true);
    };

    const handleAddSource = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setIsSaving(true);
        const formData = new FormData(e.currentTarget);
        const entry = activeCatalogEntry;
        const name = String(formData.get('name') || entry?.name || selectedCatalogType).trim();
        const sourceType = String(formData.get('sourceType') || entry?.type || selectedCatalogType).trim();
        const region = String(formData.get('region') || 'Custom').trim();
        const testOnSave = formData.get('testOnSave') === 'on';

        const credentials: Record<string, string> = {};
        let host: string | undefined;
        let port: number | undefined;
        let databaseName: string | undefined;
        let schemaName: string | undefined;
        let warehouse: string | undefined;
        let username: string | undefined;

        for (const field of entry?.requiredConfigFields ?? []) {
            const val = String(formData.get(field.key) || '').trim();
            if (!val) continue;
            if (field.target === 'host') host = val;
            else if (field.target === 'port') port = Number(val);
            else if (field.target === 'databaseName') databaseName = val;
            else if (field.target === 'schemaName') schemaName = val;
            else if (field.target === 'warehouse') warehouse = val;
            else if (field.target === 'username') username = val;
            else credentials[field.key] = val;
        }

        try {
            const created = await createDataSource({
                name,
                type: entry?.category || sourceType,
                sourceType,
                region,
                host,
                port,
                databaseName,
                schemaName,
                warehouse,
                username,
                credentials,
                testOnSave,
            });
            await reloadSources();
            setShowAddModal(false);
            const testResult = (created as { testResult?: { connected?: boolean; status?: string; error?: string } }).testResult;
            if (testResult?.connected) {
                addToast(`${name} connected and verified live!`, 'success');
            } else if (testResult) {
                addToast(`${name} saved — Status: ${testResult.status} (${testResult.error || 'Not Connected'})`, 'info');
            } else {
                addToast(`${name} saved as Not Connected`, 'info');
            }
        } catch (err: any) {
            addToast(err?.message || 'Failed to save connector configuration', 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleTestConnection = async (ds: DataSource) => {
        if (!ds.id) {
            openConfigureModal(ds);
            return;
        }
        setIsTestingId(ds.id);
        try {
            const result = await testDataSource(ds.id);
            await reloadSources();
            if (selectedSource?.id === ds.id) {
                setSelectedSource(prev => prev ? {
                    ...prev,
                    status: result.status as DataSource['status'],
                    health: result.connected ? 100 : 0,
                    errorMessage: result.connected ? null : (result.error ?? result.status),
                    lastSync: result.connected ? new Date().toISOString() : prev.lastSync,
                } : null);
            }
            if (result.connected) {
                addToast(`${ds.name} verified (${result.latencyMs}ms)`, 'success');
            } else {
                addToast(`${ds.name}: ${result.status} — ${result.error || 'Unable to connect'}`, 'error');
            }
        } catch (err: any) {
            addToast(err?.message || 'Connection test failed', 'error');
        } finally {
            setIsTestingId(null);
        }
    };

    const handleExecuteQuery = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedSource?.id) return;
        setIsQuerying(true);
        setQueryResult(null);
        try {
            const result = await queryDataSource(selectedSource.id, liveQueryText);
            setQueryResult(result);
            await reloadSources();
            if (!result.retrieved) {
                addToast(`${result.status}: ${result.error || result.summary}`, 'error');
            }
        } catch (err: any) {
            addToast(err?.message || 'Query failed', 'error');
        } finally {
            setIsQuerying(false);
        }
    };

    const handleDeleteSource = async (source: DataSource) => {
        if (!source.id) {
            addToast('Unconfigured catalog entries cannot be deleted', 'info');
            return;
        }
        try {
            await deleteDataSource(source.id);
            await reloadSources();
            setSelectedSource(null);
            setQueryResult(null);
            addToast(`Source "${source.name}" deleted from Supabase`, 'info');
        } catch (err: any) {
            addToast(err?.message || 'Failed to delete data source', 'error');
        }
    };

    const configuredSources = sources.filter(s => s.configured);
    const connectedCount = sources.filter(s => s.status === 'Connected').length;

    return (
        <div style={{ flex: 1, overflow: 'auto', padding: 40 }}>
            {/* Header Area */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 32 }}>
                <div>
                    <h2 style={{ fontSize: 26, fontWeight: 700, color: 'var(--qs-gray-900)', marginBottom: 6, letterSpacing: '-0.02em' }}>
                        Data Integrations
                    </h2>
                    <p style={{ fontSize: 14, color: 'var(--qs-gray-500)' }}>
                        Configure encrypted enterprise connectors, validate live connections, and query verified data sources.
                    </p>
                </div>
                <div style={{ display: 'flex', gap: 10 }}>
                    <div style={{ position: 'relative' }}>
                        <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--qs-gray-400)' }} />
                        <input
                            placeholder="Search sources..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            style={{
                                padding: '6px 12px 6px 32px',
                                fontSize: 13,
                                border: '1px solid var(--qs-gray-200)',
                                borderRadius: 6,
                                width: 200,
                                background: '#fff'
                            }}
                        />
                    </div>

                    <div style={{ position: 'relative' }}>
                        <button
                            className="btn btn-secondary"
                            style={{ padding: '6px 12px', fontSize: 13, gap: 6 }}
                            onClick={() => setShowFilterDrop(!showFilterDrop)}
                        >
                            <Filter size={14} /> {filterStatus === 'All' ? 'Filter' : filterStatus}
                        </button>

                        <AnimatePresence>
                            {showFilterDrop && (
                                <motion.div
                                    initial={{ opacity: 0, y: 5 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: 5 }}
                                    className="card"
                                    style={{
                                        position: 'absolute', right: 0, top: 'calc(100% + 8px)',
                                        width: 170, zIndex: 100, padding: 4,
                                        boxShadow: 'var(--shadow-lg)'
                                    }}
                                >
                                    {(['All', 'Connected', 'Not Configured', 'Failed'] as const).map(status => (
                                        <button
                                            key={status}
                                            onClick={() => { setFilterStatus(status); setShowFilterDrop(false); }}
                                            style={{
                                                width: '100%', textAlign: 'left', padding: '8px 12px',
                                                border: 'none', background: filterStatus === status ? 'var(--qs-blue-light)' : 'transparent',
                                                borderRadius: 4, fontSize: 13, cursor: 'pointer',
                                                color: filterStatus === status ? 'var(--qs-blue)' : 'var(--qs-gray-700)'
                                            }}
                                        >
                                            {status}
                                        </button>
                                    ))}
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                    <button
                        className="btn btn-primary"
                        style={{ padding: '6px 16px', fontSize: 13, borderRadius: 6 }}
                        onClick={() => openConfigureModal()}
                    >
                        <Plus size={14} /> Configure Source
                    </button>
                </div>
            </div>

            {/* Stats overview */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 32 }}>
                {[
                    { label: 'Verified Connected', value: String(connectedCount), icon: <Database size={16} />, color: 'var(--qs-blue)' },
                    { label: 'Configured Sources', value: String(configuredSources.length), icon: <ShieldCheck size={16} />, color: 'var(--qs-green)' },
                    { label: 'Retrieved Records', value: configuredSources.reduce((sum, s) => sum + (Number(s.records) || 0), 0).toLocaleString(), icon: <Activity size={16} />, color: 'var(--qs-gray-700)' },
                    { label: 'Connection Health', value: configuredSources.length > 0 ? `${Math.round(configuredSources.reduce((sum, s) => sum + s.health, 0) / configuredSources.length)}%` : 'Unconfigured', icon: <Activity size={16} />, color: 'var(--qs-blue)' },
                ].map((stat, i) => (
                    <div key={i} className="card card-body" style={{ padding: '16px 20px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--qs-gray-400)', marginBottom: 8 }}>
                            <span style={{ color: stat.color }}>{stat.icon}</span>
                            <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{stat.label}</span>
                        </div>
                        <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--qs-gray-900)' }}>{stat.value}</div>
                    </div>
                ))}
            </div>

            {/* Grid of sources */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 20 }}>
                {filteredSources.map((ds) => (
                    <motion.div
                        key={ds.id || ds.name}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="card card-body"
                        whileHover={{ y: -4, boxShadow: 'var(--shadow-xl)' }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
                            <div>
                                <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--qs-gray-900)', margin: 0 }}>{ds.name}</h3>
                                <span style={{ fontSize: 12, color: 'var(--qs-gray-400)' }}>{ds.type}</span>
                            </div>
                            <span className={`badge ${statusBadgeClass(ds.status)}`}>
                                {ds.status}
                            </span>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                                <span style={{ fontSize: 12, color: 'var(--qs-gray-500)' }}>Live Health</span>
                                <span style={{ fontSize: 12, fontWeight: 600, color: ds.health > 0 ? 'var(--qs-green-dark)' : 'var(--qs-gray-500)' }}>
                                    {ds.health}%
                                </span>
                            </div>
                            <div className="health-bar">
                                <div
                                    className="health-bar-fill"
                                    style={{
                                        width: `${ds.health}%`,
                                        background: ds.health > 0 ? 'var(--qs-green)' : 'var(--qs-yellow)'
                                    }}
                                />
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 8 }}>
                                <div>
                                    <div style={{ fontSize: 10, color: 'var(--qs-gray-400)', fontWeight: 600, textTransform: 'uppercase' }}>Records</div>
                                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--qs-gray-900)' }}>{ds.records}</div>
                                </div>
                                <div>
                                    <div style={{ fontSize: 10, color: 'var(--qs-gray-400)', fontWeight: 600, textTransform: 'uppercase' }}>Last Sync</div>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--qs-gray-900)', wordBreak: 'break-word' }}>{ds.lastSync}</div>
                                </div>
                            </div>
                            {ds.errorMessage && (
                                <div style={{ fontSize: 11, color: '#b91c1c', background: '#fef2f2', padding: '6px 8px', borderRadius: 4 }}>
                                    {ds.errorMessage}
                                </div>
                            )}
                        </div>

                        <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--qs-gray-50)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 11, color: 'var(--qs-gray-400)', display: 'flex', alignItems: 'center', gap: 4 }}>
                                Region: <span style={{ color: 'var(--qs-gray-700)', fontWeight: 600 }}>{ds.region}</span>
                            </span>
                            {ds.configured ? (
                                <div style={{ display: 'flex', gap: 6 }}>
                                    <button
                                        className="btn-ghost"
                                        style={{ fontSize: 11, padding: '3px 8px' }}
                                        disabled={isTestingId === ds.id}
                                        onClick={() => handleTestConnection(ds)}
                                    >
                                        {isTestingId === ds.id ? 'Testing...' : 'Test'}
                                    </button>
                                    <button
                                        className="btn-ghost"
                                        style={{ fontSize: 11, padding: '3px 8px' }}
                                        onClick={() => {
                                            setQueryResult(null);
                                            setLiveQueryText('');
                                            setSelectedSource(ds);
                                        }}
                                    >
                                        Manage
                                    </button>
                                </div>
                            ) : (
                                <button
                                    className="btn-ghost"
                                    style={{ fontSize: 11, padding: '3px 8px' }}
                                    onClick={() => openConfigureModal(ds)}
                                >
                                    Configure
                                </button>
                            )}
                        </div>
                    </motion.div>
                ))}
            </div>

            {filteredSources.length === 0 && (
                <div style={{ textAlign: 'center', padding: '80px 0', color: 'var(--qs-gray-500)' }}>
                    <Database size={48} style={{ opacity: 0.2, marginBottom: 16 }} />
                    <p>No data sources match your search or filter.</p>
                </div>
            )}

            <ConnectPrivateDataPanel />

            {/* Modals */}
            <AnimatePresence>
                {showAddModal && (
                    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(4px)' }}>
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="card"
                            style={{ width: '100%', maxWidth: 520, maxHeight: '90vh', overflow: 'auto', padding: 28, position: 'relative' }}
                        >
                            <button
                                onClick={() => setShowAddModal(false)}
                                style={{ position: 'absolute', right: 20, top: 20, background: 'none', border: 'none', color: 'var(--qs-gray-400)', cursor: 'pointer' }}
                                aria-label="Close"
                            >
                                <X size={20} />
                            </button>
                            <h3 style={{ fontSize: 19, fontWeight: 700, marginBottom: 6 }}>Configure Enterprise Connector</h3>
                            <p style={{ fontSize: 13, color: 'var(--qs-gray-500)', marginBottom: 18 }}>
                                Credentials are encrypted server-side (AES-256-GCM) and validated directly against your live system.
                            </p>

                            <form onSubmit={handleAddSource} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                                    <div>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4, color: 'var(--qs-gray-600)' }}>CONNECTOR TYPE</label>
                                        <select
                                            name="sourceType"
                                            value={selectedCatalogType}
                                            onChange={(e) => setSelectedCatalogType(e.target.value)}
                                            className="input-modern"
                                            style={{ width: '100%', padding: '8px 10px' }}
                                        >
                                            {(catalog.length > 0 ? catalog : INITIAL_SOURCES.map(s => ({ type: s.sourceType || s.name.toLowerCase(), name: s.name }))).map(c => (
                                                <option key={c.type} value={c.type}>{c.name}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4, color: 'var(--qs-gray-600)' }}>DISPLAY NAME</label>
                                        <input
                                            name="name"
                                            required
                                            defaultValue={activeCatalogEntry?.name || ''}
                                            key={selectedCatalogType}
                                            className="input-modern"
                                            style={{ width: '100%', padding: '8px 10px' }}
                                        />
                                    </div>
                                </div>

                                {activeCatalogEntry && (
                                    <div style={{ fontSize: 11, color: 'var(--qs-gray-500)', background: 'var(--qs-gray-50)', padding: '8px 10px', borderRadius: 6 }}>
                                        <strong>Protocol:</strong> {activeCatalogEntry.protocol} ({activeCatalogEntry.sdkOrApi})
                                    </div>
                                )}

                                {(activeCatalogEntry?.requiredConfigFields ?? []).map((field) => (
                                    <div key={field.key}>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4, color: 'var(--qs-gray-600)' }}>
                                            {field.label.toUpperCase()}
                                        </label>
                                        {field.key === 'privateKey' || field.key === 'serviceAccountJson' ? (
                                            <textarea
                                                name={field.key}
                                                rows={3}
                                                placeholder={field.placeholder}
                                                className="input-modern"
                                                style={{ width: '100%', padding: '8px 10px', fontFamily: 'monospace', fontSize: 12 }}
                                            />
                                        ) : (
                                            <input
                                                name={field.key}
                                                type={field.secret ? 'password' : 'text'}
                                                placeholder={field.placeholder}
                                                className="input-modern"
                                                style={{ width: '100%', padding: '8px 10px' }}
                                            />
                                        )}
                                    </div>
                                ))}

                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'center' }}>
                                    <div>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4, color: 'var(--qs-gray-600)' }}>REGION</label>
                                        <input name="region" defaultValue="Custom" className="input-modern" style={{ width: '100%', padding: '8px 10px' }} />
                                    </div>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginTop: 14, cursor: 'pointer' }}>
                                        <input type="checkbox" name="testOnSave" defaultChecked />
                                        Test live connection on save
                                    </label>
                                </div>

                                <div style={{ marginTop: 8, display: 'flex', gap: 12 }}>
                                    <button type="button" onClick={() => setShowAddModal(false)} className="btn btn-secondary" style={{ flex: 1 }}>Cancel</button>
                                    <button type="submit" disabled={isSaving} className="btn btn-primary" style={{ flex: 1 }}>
                                        {isSaving ? 'Validating & Saving...' : 'Save & Verify'}
                                    </button>
                                </div>
                            </form>
                        </motion.div>
                    </div>
                )}

                {selectedSource && (
                    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(4px)' }}>
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="card"
                            style={{ width: '100%', maxWidth: 760, maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
                        >
                            <div style={{ padding: '20px 28px', borderBottom: '1px solid var(--qs-gray-100)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                                    <div style={{ width: 44, height: 44, borderRadius: 10, background: 'var(--qs-blue-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--qs-blue)' }}>
                                        <Database size={22} />
                                    </div>
                                    <div>
                                        <h3 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>{selectedSource.name}</h3>
                                        <span style={{ fontSize: 12, color: 'var(--qs-gray-500)' }}>
                                            {selectedSource.type} {selectedSource.protocol ? `• ${selectedSource.protocol}` : ''}
                                        </span>
                                    </div>
                                </div>
                                <button onClick={() => setSelectedSource(null)} style={{ background: 'none', border: 'none', color: 'var(--qs-gray-400)', cursor: 'pointer' }} aria-label="Close">
                                    <X size={22} />
                                </button>
                            </div>

                            <div style={{ flex: 1, padding: 28, overflow: 'auto' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginBottom: 22 }}>
                                    <div style={{ padding: 14, background: 'var(--qs-gray-50)', borderRadius: 10 }}>
                                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--qs-gray-400)', textTransform: 'uppercase', marginBottom: 4 }}>Verified Status</div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                                            {selectedSource.status === 'Connected'
                                                ? <Check size={14} color="var(--qs-green)" />
                                                : <AlertCircle size={14} color="#b91c1c" />}
                                            {selectedSource.status}
                                        </div>
                                    </div>
                                    <div style={{ padding: 14, background: 'var(--qs-gray-50)', borderRadius: 10 }}>
                                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--qs-gray-400)', textTransform: 'uppercase', marginBottom: 4 }}>Host / Endpoint</div>
                                        <div style={{ fontSize: 13, fontWeight: 600, wordBreak: 'break-word' }}>{selectedSource.host || 'Unconfigured'}</div>
                                    </div>
                                    <div style={{ padding: 14, background: 'var(--qs-gray-50)', borderRadius: 10 }}>
                                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--qs-gray-400)', textTransform: 'uppercase', marginBottom: 4 }}>Last Verified Sync</div>
                                        <div style={{ fontSize: 12, fontWeight: 600, wordBreak: 'break-word' }}>{selectedSource.lastSync}</div>
                                    </div>
                                </div>

                                {selectedSource.errorMessage && (
                                    <div style={{ marginBottom: 18, padding: 12, borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: 13 }}>
                                        <strong>Connection Error:</strong> {selectedSource.errorMessage}
                                    </div>
                                )}

                                <h4 style={{ fontSize: 14, fontWeight: 700, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <Info size={16} color="var(--qs-blue)" /> Live Read-Only Query Verification
                                </h4>
                                <form onSubmit={handleExecuteQuery} style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                                    <input
                                        value={liveQueryText}
                                        onChange={(e) => setLiveQueryText(e.target.value)}
                                        placeholder="Optional read-only query (e.g. SELECT 1, SOQL, GraphQL, or leave blank for schema/health)"
                                        className="input-modern"
                                        style={{ flex: 1, padding: '8px 12px', fontSize: 13 }}
                                    />
                                    <button type="submit" disabled={isQuerying} className="btn btn-primary" style={{ gap: 6, padding: '8px 14px', fontSize: 13 }}>
                                        <Play size={14} /> {isQuerying ? 'Executing...' : 'Run Query'}
                                    </button>
                                </form>

                                {queryResult && (
                                    <div style={{ border: '1px solid var(--qs-gray-200)', borderRadius: 8, padding: 12, background: 'var(--qs-gray-50)' }}>
                                        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>
                                            Status: {queryResult.status} · Latency: {queryResult.latencyMs}ms · Rows: {queryResult.rowCount}
                                        </div>
                                        <div style={{ fontSize: 12, color: 'var(--qs-gray-600)', marginBottom: 8 }}>
                                            {queryResult.error || queryResult.summary}
                                        </div>
                                        {queryResult.rows.length > 0 && (
                                            <pre style={{ margin: 0, maxHeight: 200, overflow: 'auto', fontSize: 11, background: '#fff', padding: 10, borderRadius: 6 }}>
                                                {JSON.stringify(queryResult.rows.slice(0, 20), null, 2)}
                                            </pre>
                                        )}
                                    </div>
                                )}
                            </div>

                            <div style={{ padding: '16px 28px', borderTop: '1px solid var(--qs-gray-100)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--qs-gray-50)' }}>
                                <button
                                    className="btn btn-secondary"
                                    style={{ padding: '8px 16px', fontSize: 13, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--qs-red)' }}
                                    onClick={() => handleDeleteSource(selectedSource)}
                                >
                                    <Trash2 size={14} /> Delete Source
                                </button>
                                <div style={{ display: 'flex', gap: 10 }}>
                                    <button
                                        className="btn btn-secondary"
                                        style={{ padding: '8px 16px', fontSize: 13, gap: 6 }}
                                        disabled={isTestingId === selectedSource.id}
                                        onClick={() => handleTestConnection(selectedSource)}
                                    >
                                        <RefreshCw size={14} /> {isTestingId === selectedSource.id ? 'Testing...' : 'Test Connection'}
                                    </button>
                                    <button onClick={() => setSelectedSource(null)} className="btn btn-primary" style={{ padding: '8px 18px', fontSize: 13 }}>Done</button>
                                </div>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
        </div>
    );
}
