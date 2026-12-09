import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrc = path.resolve(__dirname, '../src');

test('UI cleanup removed decorative emojis from Hero, ThreatsTable, LightDashboard, and ReliabilityDashboard', () => {
    const filesToCheck = [
        'pages/landing/Hero.tsx',
        'components/dashboard/ThreatsTable.tsx',
        'pages/dashboards/LightDashboard.tsx',
        'pages/dashboards/ReliabilityDashboard.tsx',
    ];
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    for (const rel of filesToCheck) {
        const content = fs.readFileSync(path.join(frontendSrc, rel), 'utf8');
        assert.equal(emojiRegex.test(content), false, `Found unexpected emoji in ${rel}`);
    }
});

test('Public legal routes /terms and /privacy and legal document component are wired', () => {
    const app = fs.readFileSync(path.join(frontendSrc, 'App.tsx'), 'utf8');
    assert.match(app, /path="\/terms"/);
    assert.match(app, /path="\/privacy"/);
    const legal = fs.readFileSync(path.join(frontendSrc, 'pages/LegalDocument.tsx'), 'utf8');
    assert.match(legal, /Terms of Service/);
    assert.match(legal, /Privacy Policy/);
    assert.match(legal, /Legal Counsel Review Draft/);
});

test('Private Data Uploads panel and Notifications bell drawer are wired into UI and API client', () => {
    const client = fs.readFileSync(path.join(frontendSrc, 'api/client.ts'), 'utf8');
    assert.match(client, /export async function listNotificationsApi/);
    assert.match(client, /export async function getNotificationChannelsApi/);
    assert.match(client, /export async function acknowledgeNotificationApi/);

    const dataPage = fs.readFileSync(path.join(frontendSrc, 'pages/Data.tsx'), 'utf8');
    assert.match(dataPage, /PrivateDataPanel/);

    const topBar = fs.readFileSync(path.join(frontendSrc, 'components/layout/TopBar.tsx'), 'utf8');
    assert.match(topBar, /listNotificationsApi/);
    assert.match(topBar, /acknowledgeNotificationApi/);
});

test('Explain This and What-If Sandbox are integrated into simulation dashboard and session steps', () => {
    const tabs = fs.readFileSync(path.join(frontendSrc, 'components/dashboard/DashboardTabs.tsx'), 'utf8');
    assert.match(tabs, /ExplainAndWhatIfPanel/);
    assert.match(tabs, /id="whatif"/);

    const panel = fs.readFileSync(path.join(frontendSrc, 'components/dashboard/ExplainAndWhatIfPanel.tsx'), 'utf8');
    assert.match(panel, /Explain This Simulation/);
    assert.match(panel, /What If\? Scenario Sandbox/);

    const stepCard = fs.readFileSync(path.join(frontendSrc, 'components/session/StepCard.tsx'), 'utf8');
    assert.match(stepCard, /Explain This/);
});


test('Auth signup step 2 enforces explicit Terms and Privacy consent checkbox', () => {
    const auth = fs.readFileSync(path.join(frontendSrc, 'pages/Auth.tsx'), 'utf8');
    assert.match(auth, /acceptedLegal/);
    assert.match(auth, /Please accept the Terms of Service and Privacy Policy/);
});
