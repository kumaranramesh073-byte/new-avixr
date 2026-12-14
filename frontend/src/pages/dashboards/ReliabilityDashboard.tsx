import { useState, useEffect } from 'react';
import '../../styles/agent-dashboard.css';
import { useAgentReport } from '../../hooks/useAgentReport';
import { useSessionStore } from '../../store/sessionStore';
import AgentReportPanel from '../../components/dashboard/AgentReportPanel';
import DashboardHeader from '../../components/layout/DashboardHeader';
import { Shield } from 'lucide-react';

const TABS = ['Overview', 'CMMS Assets', 'Asset Models', 'Reliability Risk Score', 'Asset Alerts', 'Sensor Health', 'Events'];

interface CmmsAsset { id: string; name: string; status: string; healthScore: number; lastMaint: string }
interface AssetModel { name: string; version: string; type: string; accuracy: string; lastRetrained: string }
interface SensorHealth { sensor: string; type: string; value: string; status: string; signal: string }
interface RiskContrib { feature: string; desc: string; contrib: number; value: string; unit: string }
interface RiskAlert { id: string; score: number; risk: string; date: string; status: string }
interface SideAlert { id: string; model: string; risk: number; date: string }

interface ReliabilityReportPayload {
    riskTrend?: number[];
    assets?: CmmsAsset[];
    models?: AssetModel[];
    sensors?: SensorHealth[];
    contributors?: RiskContrib[];
    alerts?: RiskAlert[];
    sideAlerts?: SideAlert[];
}

function parseReportOutput(output: string | null): ReliabilityReportPayload {
    if (!output) return {};
    try {
        const parsed = JSON.parse(output) as ReliabilityReportPayload;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

export default function ReliabilityDashboard() {
    const [activeTab, setActiveTab] = useState('Reliability Risk Score');
    const { globalSearch, setGlobalSearch } = useSessionStore();
    const report = useAgentReport('RiskSynthesis');

    // Derive live metrics/alerts from RiskSynthesis agent report (no static mock arrays)
    const liveData = parseReportOutput(report.output);
    const riskBars: number[] = Array.isArray(liveData.riskTrend) ? liveData.riskTrend : [];
    const cmmsAssets: CmmsAsset[] = Array.isArray(liveData.assets) ? liveData.assets : [];
    const assetModels: AssetModel[] = Array.isArray(liveData.models) ? liveData.models : [];
    const sensorHealth: SensorHealth[] = Array.isArray(liveData.sensors) ? liveData.sensors : [];
    const contribs: RiskContrib[] = Array.isArray(liveData.contributors) ? liveData.contributors : [];
    const alerts: RiskAlert[] = Array.isArray(liveData.alerts) ? liveData.alerts : [];
    const sideAlerts: SideAlert[] = Array.isArray(liveData.sideAlerts) ? liveData.sideAlerts : [];

    // React to global search changes
    useEffect(() => {
        if (globalSearch) {
            report.rerun(globalSearch);
        }
    }, [globalSearch]);

    const handleSearchShortcut = (query: string) => {
        setGlobalSearch(query);
        report.rerun(query);
    };

    const renderTabContent = () => {
        switch (activeTab) {
            case 'CMMS Assets':
                return (
                    <div className="dash-panel">
                        <div className="dash-panel-header">Connected CMMS Assets</div>
                        <table className="dash-table">
                            <thead><tr><th>Asset ID</th><th>Name</th><th>Status</th><th>Health Score</th><th>Last Maint.</th></tr></thead>
                            <tbody>
                                {cmmsAssets.map(a => (
                                    <tr key={a.id}>
                                        <td className="link">{a.id}</td>
                                        <td>{a.name}</td>
                                        <td><span className={`dash-badge ${a.status.toLowerCase()}`}>{a.status}</span></td>
                                        <td>{a.healthScore}%</td>
                                        <td>{a.lastMaint}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                );
            case 'Asset Models':
                return (
                    <div className="dash-panel">
                        <div className="dash-panel-header">Active Reliability Models</div>
                        <table className="dash-table">
                            <thead><tr><th>Model Name</th><th>Version</th><th>Architectural Type</th><th>Accuracy</th><th>Retrained</th></tr></thead>
                            <tbody>
                                {assetModels.map(m => (
                                    <tr key={m.name}>
                                        <td className="link">{m.name}</td>
                                        <td>{m.version}</td>
                                        <td>{m.type}</td>
                                        <td style={{ fontWeight: 600, color: '#16a34a' }}>{m.accuracy}</td>
                                        <td>{m.lastRetrained}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                );
            case 'Sensor Health':
                return (
                    <div className="dash-panel">
                        <div className="dash-panel-header">Real-time Sensor Monitoring</div>
                        <table className="dash-table">
                            <thead><tr><th>Sensor ID</th><th>Category</th><th>Current Value</th><th>Status</th><th>Signal</th></tr></thead>
                            <tbody>
                                {sensorHealth.map(s => (
                                    <tr key={s.sensor}>
                                        <td className="link">{s.sensor}</td>
                                        <td>{s.type}</td>
                                        <td>{s.value}</td>
                                        <td><span className={`dash-badge ${s.status === 'Online' ? 'success' : 'warning'}`}>{s.status}</span></td>
                                        <td>{s.signal}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                );
            case 'Reliability Risk Score':
            default:
                return (
                    <>
                        <div className="kpi-row kpi-row-4">
                            <div className="kpi-card">
                                <div className="kpi-label">Current Risk Score</div>
                                <div className="kpi-value" style={{ color: '#d97706' }}>27</div>
                            </div>
                            <div className="kpi-card">
                                <div className="kpi-label">Open Risk Score Alerts</div>
                                <div className="kpi-value">4</div>
                            </div>
                            <div className="kpi-card">
                                <div className="kpi-label">Open Sensor Alerts</div>
                                <div className="kpi-value">0</div>
                            </div>
                            <div className="kpi-card">
                                <div className="kpi-label">Live ML Model</div>
                                <div className="kpi-value" style={{ fontSize: 17 }}>Tervis AI Engine</div>
                            </div>
                        </div>

                        <div style={{ marginBottom: 16 }}>
                            <div className="dash-panel">
                                <div className="dash-panel-header">Risk Score Analysis (Past 30 Days)</div>
                                <div className="dash-chart">
                                    <div className="chart-bars">
                                        {riskBars.map((h, i) => (
                                            <div key={i} style={{ display: 'flex', flexDirection: 'column', flex: 1, gap: 1 }}>
                                                <div className="chart-bar primary" style={{ height: `${h}%` }} />
                                                <div className="chart-bar secondary" style={{ height: `${Math.max(10, h * 0.4)}%` }} />
                                            </div>
                                        ))}
                                    </div>
                                </div>
                                <div className="chart-legend">
                                    <div className="chart-legend-item"><div className="chart-legend-dot" style={{ background: '#3b82f6' }} /> Predicted Risk</div>
                                    <div className="chart-legend-item"><div className="chart-legend-dot" style={{ background: '#a78bfa' }} /> Actual Risk</div>
                                    <div className="chart-legend-item"><div className="chart-legend-dot" style={{ background: '#22c55e' }} /> Sensor Variance</div>
                                </div>
                            </div>
                        </div>

                        <div style={{ marginBottom: 16 }}>
                            <div className="dash-panel">
                                <div className="dash-panel-header">Reliability Risk Score Contributors</div>
                                <table className="dash-table">
                                    <thead><tr><th>Feature</th><th>Description</th><th>Contribution (%)</th><th>Value</th><th>Unit</th></tr></thead>
                                    <tbody>
                                        {contribs.map(r => (
                                            <tr key={r.feature}><td>{r.feature}</td><td>{r.desc}</td><td>{r.contrib}</td><td>{r.value}</td><td>{r.unit}</td></tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </>
                );
        }
    };

    return (
        <div className="agent-dashboard">
            <div style={{ marginBottom: 12, padding: '8px 14px', borderRadius: 8, background: '#fefce8', border: '1px solid #fde047', color: '#854d0e', fontSize: 12, fontWeight: 600 }}>
                SIMULATION / SAMPLE TELEMETRY — Asset sensor values below are illustrative sample readings; AI report above is generated dynamically.
            </div>
            <DashboardHeader
                title={<div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><Shield size={28} color="var(--qs-accent)" /> Reliability Intelligence</div>}
                breadcrumbs={['Reliability Intelligence', 'ESP-1 Analysis']}
                meta={[
                    { label: 'CRITICALITY', value: 'High', color: '#dc2626' },
                    { label: 'ASSET', value: 'ESP-1' },
                    { label: 'LOCATION', value: 'Chennai, India' }
                ]}
                onSearch={handleSearchShortcut}
                placeholder="Ask Agent about Reliability..."
            />

            <div className="agent-dash-tabs">
                {TABS.map((t) => (
                    <button
                        key={t}
                        className={`agent-dash-tab${activeTab === t ? ' active' : ''}`}
                        onClick={() => setActiveTab(t)}
                    >
                        {t}
                    </button>
                ))}
            </div>

            {/* ── Live Agent Intelligence Report ── */}
            <AgentReportPanel
                title="Risk Synthesis Intelligence Report"
                loading={report.loading}
                error={report.error}
                output={report.output}
                timestamp={report.timestamp}
                onRerun={() => report.rerun()}
            />

            <div style={{ display: 'flex', padding: '0 28px 24px' }}>
                <div style={{ flex: 1 }}>
                    {renderTabContent()}

                    <div className="dash-panel" style={{ marginTop: 24 }}>
                        <div className="dash-panel-header">AI Alerts Queue</div>
                        <table className="dash-table">
                            <thead><tr><th style={{ width: 30 }}>☐</th><th>Alert ID</th><th>Score</th><th>Risk Level</th><th>Generated On</th><th>Status</th></tr></thead>
                            <tbody>
                                {alerts.map(a => (
                                    <tr key={a.id}>
                                        <td>☐</td>
                                        <td className="link">{a.id}</td>
                                        <td><span className={`risk-dot ${a.risk.toLowerCase()}`}>{a.score}</span></td>
                                        <td>{a.risk}</td>
                                        <td>{a.date}</td>
                                        <td><span className="dash-badge open">{a.status}</span></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div style={{ width: 280, borderLeft: '1px solid var(--qs-gray-100)', background: '#fff', marginLeft: 24, paddingLeft: 24, flexShrink: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 16, color: 'var(--qs-gray-600)' }}>Live Model Health</div>
                    <div className="dash-alerts-sidebar" style={{ border: 'none', padding: 0 }}>
                        {sideAlerts.map(a => (
                            <div key={a.id} className="alert-item" style={{ borderLeft: `3px solid ${a.risk > 15 ? '#dc2626' : a.risk > 5 ? '#d97706' : '#16a34a'}`, background: 'var(--qs-gray-50)', marginBottom: 12, padding: 12, borderRadius: 6 }}>
                                <div className="alert-title" style={{ fontWeight: 700, fontSize: 12 }}>{a.model}</div>
                                <div className="alert-meta" style={{ fontSize: 11, marginTop: 4 }}>Risk Level: <strong>{a.risk}</strong><br />{a.date}</div>
                                <div className="alert-links" style={{ marginTop: 8 }}>
                                    <a style={{ fontSize: 11, color: 'var(--qs-blue)', fontWeight: 600 }}>Trained on Qsimutron Core</a>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
