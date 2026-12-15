/* ═══════════════════════════════════════════════════════════════════════════
   Enterprise GenAI Platform — Static Data Constants
   ═══════════════════════════════════════════════════════════════════════════ */

import type { DataSource, MLModel, IndustrySuite, ArchSection } from '../types';

// ─── Industry Suites ──────────────────────────────────────────────────────

export const SUITES: IndustrySuite[] = [
    {
        name: 'Asset Performance Suite',
        color: '#B45309',
        icon: 'Activity',
        description: 'Optimize asset reliability, performance, and lifecycle management',
        apps: ['Reliability', 'Process Optimization', 'Energy Management', 'Asset Connect'],
    },
    {
        name: 'Supply Chain Suite',
        color: '#1D4ED8',
        icon: 'Box',
        description: 'End-to-end supply chain visibility, optimization, and resilience',
        apps: [
            'Inventory Optimization',
            'Supply Network Risk',
            'Production Schedule',
            'Sourcing Optimization',
            'Demand Forecasting',
            'Supply Chain Orchestration',
        ],
    },
    {
        name: 'Financial Services Suite',
        color: '#7C2D12',
        icon: 'DollarSign',
        description: 'AI-powered financial risk management and compliance',
        apps: ['Anti-Money Laundering', 'Smart Lending', 'Cash Management'],
    },
    {
        name: 'Defense & Intelligence Suite',
        color: '#374151',
        icon: 'Shield',
        description: 'Mission-critical AI for national security and defense',
        apps: ['Readiness', 'Intelligence Analysis', 'Decision Advantage', 'Contested Logistics'],
    },
    {
        name: 'AI CRM Suite',
        color: '#4C1D95',
        icon: 'Users',
        description: 'Intelligent customer relationship management powered by AI',
        apps: ['Qsimutron CRM'],
    },
    {
        name: 'Sustainability Suite',
        color: '#064E3B',
        icon: 'Leaf',
        description: 'ESG monitoring, carbon tracking, and sustainability reporting',
        apps: ['Energy Management', 'ESG'],
    },
    {
        name: 'State & Local Government',
        color: '#1F2937',
        icon: 'Building',
        description: 'AI applications for government operations and citizen services',
        apps: [
            'Property Appraisal',
            'Law Enforcement',
            'GenAI for Government Programs',
            'GenAI for Constituent Services',
        ],
    },
];

// ─── Architecture Sections ────────────────────────────────────────────────

export const ARCH_SECTIONS: ArchSection[] = [
    {
        title: 'Data Integration',
        items: [
            'SAP Hana', 'Oracle', 'Salesforce', 'IBM Maximo', 'OSI PI', 'GE',
            'AWS IoT', 'Amazon Kinesis', 'Azure Data Lake', 'Weather', 'Commodity Data',
        ],
        color: '#1E40AF',
    },
    {
        title: 'Extensible Data Models',
        items: [
            'Cross-Industry Foundation', 'Reliability', 'Inventory', 'Supply Chain',
            'Energy Management', 'CRM', 'Fraud', 'Aerospace', 'Manufacturing',
            'Financial Services', 'Defense', 'Utilities', 'Healthcare', 'Oil and Gas',
        ],
        color: '#065F46',
    },
    {
        title: 'Data Persistence',
        items: [
            'NoSQL', 'RDBMS', 'Key Value Store', 'Distributed File System',
            'Cloud Object Storage', 'File Systems', 'HDFS',
        ],
        color: '#7C2D12',
    },
    {
        title: 'Connectors & Extensions',
        items: ['Canonical', 'Source', 'Expressions', 'Transform', 'IoT'],
        color: '#4C1D95',
    },
    {
        title: 'ML Framework',
        items: ['ML Pipeline', 'Qsimutron Ex Machina', 'AutoML', 'Feature Store', 'Experiment Tracking'],
        color: '#0369A1',
    },
    {
        title: 'Continuous Analytics',
        items: ['Batch', 'Map Reduce', 'Queue', 'Stream', 'CEP', 'Real-time'],
        color: '#BE185D',
    },
    {
        title: 'Platform Management',
        items: [
            'Access Control', 'Auto Scaling', 'Multitenancy', 'Time Series', 'Analytics',
            'Deployment', 'Profiling', 'Users', 'APIs', 'Encryption', 'Roles',
            'Scheduler', 'Auditing', 'Logging', 'Authentication', 'Monitoring',
            'Systems Management',
        ],
        color: '#374151',
    },
    {
        title: 'App Dev Tools',
        items: ['Jupyter', 'Eclipse', 'R Studio', 'VS Code', 'Git'],
        color: '#0F766E',
    },
    {
        title: 'UI & Viz Tools',
        items: ['Alteryx', 'Domo', 'Qlik', 'MicroStrategy', 'Tableau', 'Grafana'],
        color: '#6D28D9',
    },
    {
        title: 'UI Frameworks',
        items: ['React', 'TypeScript', 'Angular', 'Vue'],
        color: '#DC2626',
    },
];

// ─── Data Sources ─────────────────────────────────────────────────────────

export const DATA_SOURCES: DataSource[] = [
    { name: 'Snowflake', type: 'Data Warehouse', sourceType: 'snowflake', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'SAP S/4HANA', type: 'ERP System', sourceType: 'sap', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'Azure Data Lake', type: 'Cloud Storage', sourceType: 'azure', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'Salesforce CRM', type: 'CRM Platform', sourceType: 'salesforce', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'OSI PI Historian', type: 'Time Series', sourceType: 'osi_pi', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'IBM Maximo', type: 'Asset Mgmt', sourceType: 'maximo', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'Google BigQuery', type: 'Analytics', sourceType: 'bigquery', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'Delta Lake', type: 'Data Lakehouse', sourceType: 'deltalake', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'Apache Kafka', type: 'Event Streaming', sourceType: 'kafka', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'AWS Redshift', type: 'Data Warehouse', sourceType: 'redshift', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'MongoDB Atlas', type: 'Document Store', sourceType: 'mongodb', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
    { name: 'Weaviate', type: 'Vector Database', sourceType: 'weaviate', records: '0', status: 'Not Configured', health: 0, lastSync: 'Not configured', region: 'Unconfigured', configured: false },
];

// ─── ML Models ────────────────────────────────────────────────────────────

export const MODELS: MLModel[] = [
    { name: 'Reliability Prediction v3.2', type: 'Classification', accuracy: 'Unverified', lastTrained: 'Catalog', status: 'Staging', framework: 'XGBoost + LSTM', version: 'v3.2.1', predictions: '0' },
    { name: 'Demand Forecasting v2.1', type: 'Time Series', accuracy: 'Unverified', lastTrained: 'Catalog', status: 'Staging', framework: 'TFT + Prophet', version: 'v2.1.0', predictions: '0' },
    { name: 'Anomaly Detection v4.0', type: 'Unsupervised', accuracy: 'Unverified', lastTrained: 'Catalog', status: 'Staging', framework: 'Isolation Forest + AE', version: 'v4.0.3', predictions: '0' },
];

// ─── Suggestion Queries ───────────────────────────────────────────────────

export const SUGGESTIONS: string[] = [
    'Which turbine is at the highest risk of failure and what should I do about it?',
    'What are the top supply chain bottlenecks this quarter?',
    'Identify anomalies in energy consumption across all facilities',
    'Which customers are most likely to churn in the next 30 days?',
    'Optimize inventory levels for the Q2 production schedule',
    'Show me the fraud detection model performance across all regions',
    'What is the predicted demand for raw materials next quarter?',
    'Analyze equipment reliability trends over the past 6 months',
];

// ─── Agent Modes ──────────────────────────────────────────────────────────

export const AGENT_MODES = [
    'All Agents',
    'ML Insight Agent',
    'Information Retrieval Agent',
    'Dashboard Agent',
    'Optimizer Agent',
    'Action Execution Agent',
] as const;

// ─── Environment Options ──────────────────────────────────────────────────

export const ENVIRONMENTS = ['default', 'production', 'staging', 'development'] as const;

// ─── Studio Tabs ──────────────────────────────────────────────────────────

export const STUDIO_TABS = [
    'Qsimutron Data Studio',
    'Qsimutron Applications Studio',
    'Qsimutron ML Studio',
    'Qsimutron DevOps Studio',
] as const;

// ─── Agent Types for Architecture page ────────────────────────────────────

export const AGENT_TYPES = [
    'ML Insight\nAI Agent',
    'Information Retrieval\nAI Agent',
    'Dashboard\nAI Agent',
    'Optimizer\nAI Agent',
    'Action Execution\nAI Agent',
] as const;

export const DATA_PLATFORMS = [
    'Azure', 'Snowflake', 'Qsimutron', 'Delta Lake', 'BigQuery', 'Gurobi', 'Weaviate', 'Kafka',
] as const;
