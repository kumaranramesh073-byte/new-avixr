import { create } from 'zustand';

interface Connector {
    id: string;
    name: string;
    icon: string;
    status: 'Live' | 'Not connected';
    category: string;
    color: string;
}

interface Action {
    id: string;
    title: string;
    meta: string;
    priority: 'critical' | 'high' | 'medium';
    progress: number;
    status: 'queued' | 'running' | 'done';
}

interface DashboardState {
    connectors: Connector[];
    metrics: {
        activeConnectors: number;
        criticalAlerts: number;
        autonomousActions: number;
    };
    alerts: Array<{ id: string; title: string; meta: string; tag: string; type: 'critical' | 'warning' | 'healthy' | 'info' }>;
    actions: Action[];

    setConnectors: (connectors: Connector[]) => void;
    runAction: (id: string) => void;
    runAllActions: () => void;
}

export const useDashboardStore = create<DashboardState>((set) => ({
    connectors: [
        { id: 'snowflake', name: 'Snowflake', icon: '❄️', status: 'Not connected', category: 'Data Warehouse', color: '#e0f2fe' },
        { id: 'sap', name: 'SAP S/4HANA', icon: '🏢', status: 'Not connected', category: 'ERP System', color: '#fef3c7' },
        { id: 'azure', name: 'Azure Data Lake', icon: '☁️', status: 'Not connected', category: 'Cloud Storage', color: '#e3f2fd' },
        { id: 'bigquery', name: 'Google BigQuery', icon: '📊', status: 'Not connected', category: 'Analytics', color: '#ede9fe' },
        { id: 'salesforce', name: 'Salesforce CRM', icon: '💼', status: 'Not connected', category: 'CRM', color: '#e0f2fe' },
        { id: 'deltalake', name: 'Delta Lake', icon: '🔺', status: 'Not connected', category: 'Data Lakehouse', color: '#fce4ec' },
        { id: 'redshift', name: 'AWS Redshift', icon: '🗄️', status: 'Not connected', category: 'Data Warehouse', color: '#f5f5f4' },
        { id: 'mongodb', name: 'MongoDB Atlas', icon: '🍃', status: 'Not connected', category: 'Document Store', color: '#e8f5e9' },
        { id: 'kafka', name: 'Apache Kafka', icon: '⚡', status: 'Not connected', category: 'Event Streaming', color: '#ede9fe' },
        { id: 'weaviate', name: 'Weaviate', icon: '🧠', status: 'Not connected', category: 'Vector DB', color: '#f4f4f5' },
    ],
    metrics: {
        activeConnectors: 0,
        criticalAlerts: 0,
        autonomousActions: 0,
    },
    alerts: [],
    actions: [],

    setConnectors: (connectors) => set((state) => ({
        connectors,
        metrics: {
            ...state.metrics,
            activeConnectors: connectors.filter(c => c.status === 'Live').length,
        },
    })),

    runAction: () => {},
    runAllActions: () => {},
}));
