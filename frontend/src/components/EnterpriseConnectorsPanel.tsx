import { useEffect, useState } from 'react';
import { Database, Play, RefreshCw, Trash2, Plus, CheckCircle2, AlertCircle } from 'lucide-react';
import { useToastStore } from '../store/toastStore';
import {
    listEnterpriseConnectorsApi,
    createEnterpriseConnectorApi,
    connectEnterpriseConnectorApi,
    checkEnterpriseConnectorHealthApi,
    discoverEnterpriseConnectorSchemaApi,
    queryEnterpriseConnectorApi,
    deleteEnterpriseConnectorApi,
    type EnterpriseConnectorItem,
    type EnterpriseConnectorType,
} from '../api/client';

export default function EnterpriseConnectorsPanel() {
    const addToast = useToastStore((s) => s.addToast);
    const [connectors, setConnectors] = useState<EnterpriseConnectorItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [type, setType] = useState<EnterpriseConnectorType>('snowflake');
    const [name, setName] = useState('');
    const [host, setHost] = useState('');
    const [databaseName, setDatabaseName] = useState('');
    const [schemaName, setSchemaName] = useState('');
    const [secretValue, setSecretValue] = useState('');
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [schemaTables, setSchemaTables] = useState<
        Array<{ tableName: string; schemaName?: string; columns: Array<{ name: string; dataType: string }> }>
    >([]);
    const [sql, setSql] = useState('SELECT 1 AS ok');
    const [queryResult, setQueryResult] = useState<{
        columns: string[];
        rows: Record<string, unknown>[];
        rowCount: number;
    } | null>(null);

    const loadConnectors = async () => {
        setLoading(true);
        try {
            const res = await listEnterpriseConnectorsApi();
            setConnectors(res.connectors ?? []);
        } catch {
            // Unauthenticated or offline fallback
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void loadConnectors();
    }, []);

    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim()) return;
        const credentials: Record<string, unknown> =
            type === 'bigquery'
                ? { serviceAccountJson: secretValue.trim() }
                : type === 'delta_lake'
                    ? { sasToken: secretValue.trim() }
                    : { password: secretValue.trim() };
        try {
            const res = await createEnterpriseConnectorApi({
                type,
                name: name.trim(),
                host: host.trim() || undefined,
                databaseName: databaseName.trim() || undefined,
                schemaName: schemaName.trim() || undefined,
                credentials,
            });
            setConnectors((prev) => [res.connector, ...prev]);
            setName('');
            setHost('');
            setDatabaseName('');
            setSchemaName('');
            setSecretValue('');
            addToast(`Enterprise connector created: ${res.connector.name}`, 'success');
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Failed to create connector', 'error');
        }
    };

    const handleTestConnection = async (connectorId: string) => {
        try {
            await connectEnterpriseConnectorApi(connectorId);
            const health = await checkEnterpriseConnectorHealthApi(connectorId);
            addToast(
                health.healthy ? `Connection healthy (${health.latencyMs}ms)` : health.errorMessage || 'Connection unhealthy',
                health.healthy ? 'success' : 'error'
            );
            await loadConnectors();
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Connection test failed', 'error');
        }
    };

    const handleDiscoverSchema = async (connectorId: string) => {
        setSelectedId(connectorId);
        try {
            const res = await discoverEnterpriseConnectorSchemaApi(connectorId);
            setSchemaTables(res.tables ?? []);
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Schema discovery failed', 'error');
        }
    };

    const handleRunQuery = async () => {
        if (!selectedId || !sql.trim()) return;
        try {
            const res = await queryEnterpriseConnectorApi(selectedId, sql.trim(), 50);
            setQueryResult(res);
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Read-only query failed', 'error');
        }
    };

    const handleDelete = async (connectorId: string) => {
        try {
            await deleteEnterpriseConnectorApi(connectorId);
            setConnectors((prev) => prev.filter((c) => c.connectorId !== connectorId));
            if (selectedId === connectorId) {
                setSelectedId(null);
                setSchemaTables([]);
                setQueryResult(null);
            }
            addToast('Connector removed', 'success');
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Delete failed', 'error');
        }
    };

    return (
        <div className="card" style={{ padding: 24, marginTop: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Database size={18} />
                    <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                        Enterprise Data Connectors (Snowflake, BigQuery, Delta Lake)
                    </h3>
                </div>
                <button className="btn btn-secondary" onClick={loadConnectors} disabled={loading} style={{ fontSize: 12 }}>
                    <RefreshCw size={14} /> Refresh
                </button>
            </div>

            <form onSubmit={handleCreate} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 20 }}>
                <select value={type} onChange={(e) => setType(e.target.value as EnterpriseConnectorType)} className="input">
                    <option value="snowflake">Snowflake</option>
                    <option value="bigquery">Google BigQuery</option>
                    <option value="delta_lake">Delta Lake (ADLS)</option>
                </select>
                <input className="input" placeholder="Connector Name" value={name} onChange={(e) => setName(e.target.value)} required />
                <input className="input" placeholder={type === 'bigquery' ? 'Project ID' : 'Host / Account URL'} value={host} onChange={(e) => setHost(e.target.value)} />
                <input className="input" placeholder={type === 'delta_lake' ? 'Container' : 'Database'} value={databaseName} onChange={(e) => setDatabaseName(e.target.value)} />
                <input className="input" placeholder={type === 'bigquery' ? 'Dataset' : 'Schema / Prefix'} value={schemaName} onChange={(e) => setSchemaName(e.target.value)} />
                <input className="input" type="password" placeholder="Credential / Token / JSON" value={secretValue} onChange={(e) => setSecretValue(e.target.value)} required />
                <button type="submit" className="btn btn-primary" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                    <Plus size={14} /> Add
                </button>
            </form>

            {connectors.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {connectors.map((c) => (
                        <div key={c.connectorId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 12, border: '1px solid var(--qs-gray-200)', borderRadius: 8 }}>
                            <div>
                                <div style={{ fontWeight: 600, fontSize: 14 }}>
                                    {c.name} <span style={{ fontSize: 12, opacity: 0.7 }}>({c.type})</span>
                                </div>
                                <div style={{ fontSize: 12, opacity: 0.7, display: 'flex', alignItems: 'center', gap: 6 }}>
                                    {c.status === 'connected' ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                                    Status: {c.status}
                                </div>
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button className="btn btn-secondary" style={{ fontSize: 12 }} onClick={() => handleTestConnection(c.connectorId)}>
                                    Test
                                </button>
                                <button className="btn btn-secondary" style={{ fontSize: 12 }} onClick={() => handleDiscoverSchema(c.connectorId)}>
                                    Schema
                                </button>
                                <button className="btn btn-secondary" style={{ fontSize: 12, color: 'var(--qs-red)' }} onClick={() => handleDelete(c.connectorId)}>
                                    <Trash2 size={13} />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {selectedId && (
                <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--qs-gray-200)' }}>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                        Discovered Tables ({schemaTables.length})
                    </div>
                    {schemaTables.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                            {schemaTables.map((t) => (
                                <span key={t.tableName} style={{ fontSize: 12, padding: '4px 8px', background: 'var(--qs-gray-100)', borderRadius: 6 }}>
                                    {t.tableName} ({t.columns.length} cols)
                                </span>
                            ))}
                        </div>
                    )}
                    <div style={{ display: 'flex', gap: 8 }}>
                        <input className="input" style={{ flex: 1 }} value={sql} onChange={(e) => setSql(e.target.value)} placeholder="Read-only SELECT query..." />
                        <button className="btn btn-primary" onClick={handleRunQuery} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Play size={14} /> Run Preview
                        </button>
                    </div>
                    {queryResult && (
                        <div style={{ marginTop: 12, fontSize: 12 }}>
                            Returned {queryResult.rowCount} rows ({queryResult.columns.join(', ')})
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
