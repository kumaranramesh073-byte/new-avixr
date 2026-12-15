import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanUsageService, PlanLimitError } from '../src/services/planUsageService.js';

test('Basic plan enforces 5 OCT simulations/day and rejects 6th', () => {
    const svc = new PlanUsageService();
    for (let i = 0; i < 5; i++) svc.assertAndReserveOctSlot('org-basic', 'Basic');
    assert.throws(
        () => svc.assertAndReserveOctSlot('org-basic', 'Basic'),
        (err: unknown) => err instanceof PlanLimitError && err.code === 'OCT_DAILY_LIMIT_REACHED' && err.details.dailyLimit === 5,
    );
});

test('Plus plan enforces 15 OCT simulations/day and rejects 16th', () => {
    const svc = new PlanUsageService();
    for (let i = 0; i < 15; i++) svc.assertAndReserveOctSlot('org-plus', 'Plus');
    assert.throws(
        () => svc.assertAndReserveOctSlot('org-plus', 'Plus'),
        (err: unknown) => err instanceof PlanLimitError && err.code === 'OCT_DAILY_LIMIT_REACHED' && err.details.dailyLimit === 15,
    );
});

test('Pro plan enforces 30 OCT simulations/day and rejects 31st', () => {
    const svc = new PlanUsageService();
    for (let i = 0; i < 30; i++) svc.assertAndReserveOctSlot('org-pro', 'Pro');
    assert.throws(
        () => svc.assertAndReserveOctSlot('org-pro', 'Pro'),
        (err: unknown) => err instanceof PlanLimitError && err.code === 'OCT_DAILY_LIMIT_REACHED' && err.details.dailyLimit === 30,
    );
});

test('Monthly report limits: Basic 20/mo, Plus 75/mo, Pro 200/mo', () => {
    const svc = new PlanUsageService();
    for (let i = 0; i < 20; i++) svc.assertAndReserveReportSlot('org-b', 'Basic');
    assert.throws(() => svc.assertAndReserveReportSlot('org-b', 'Basic'), { code: 'MONTHLY_REPORT_LIMIT_REACHED' });

    for (let i = 0; i < 75; i++) svc.assertAndReserveReportSlot('org-p', 'Plus');
    assert.throws(() => svc.assertAndReserveReportSlot('org-p', 'Plus'), { code: 'MONTHLY_REPORT_LIMIT_REACHED' });

    for (let i = 0; i < 200; i++) svc.assertAndReserveReportSlot('org-pr', 'Pro');
    assert.throws(() => svc.assertAndReserveReportSlot('org-pr', 'Pro'), { code: 'MONTHLY_REPORT_LIMIT_REACHED' });
});

test('Failed simulation/report rollback does not consume quota', () => {
    const svc = new PlanUsageService();
    const release = svc.assertAndReserveOctSlot('org-fail', 'Basic');
    release();
    assert.equal(svc.getUsageSnapshot('org-fail', 'Basic').octSimulations.usedToday, 0);
});

test('Daily OCT reset at midnight and billing-cycle report reset', () => {
    const svc = new PlanUsageService();
    const day1 = new Date('2026-12-14T10:00:00Z');
    const day2 = new Date('2026-12-15T00:01:00Z');
    const nextMonth = new Date('2027-01-15T10:00:00Z');

    for (let i = 0; i < 5; i++) svc.assertAndReserveOctSlot('org-reset', 'Basic', day1);
    assert.equal(svc.getUsageSnapshot('org-reset', 'Basic', day2).octSimulations.usedToday, 0);

    for (let i = 0; i < 20; i++) svc.assertAndReserveReportSlot('org-reset', 'Basic', day1, 1);
    assert.equal(svc.getUsageSnapshot('org-reset', 'Basic', nextMonth, 1).reports.usedThisMonth, 0);
});

test('Digital Twin access: Basic locked, Plus standard, Pro advanced', () => {
    const svc = new PlanUsageService();
    assert.throws(() => svc.assertDigitalTwinAccess('Basic', 'standard'), { code: 'DIGITAL_TWIN_LOCKED' });
    assert.equal(svc.assertDigitalTwinAccess('Plus', 'standard').digitalTwinAccess, 'standard');
    assert.throws(() => svc.assertDigitalTwinAccess('Plus', 'advanced'), { code: 'DIGITAL_TWIN_LOCKED' });
    assert.equal(svc.assertDigitalTwinAccess('Pro', 'advanced').digitalTwinAccess, 'advanced');
});

test('History retention: Basic 30d, Plus 90d, Pro 365d + non-destructive upgrade/downgrade', () => {
    const svc = new PlanUsageService();
    const now = new Date('2026-12-15T00:00:00Z');
    const records = [
        { id: '10d', created_at: '2026-12-05T00:00:00Z' },
        { id: '60d', created_at: '2026-10-16T00:00:00Z' },
        { id: '200d', created_at: '2026-05-29T00:00:00Z' },
    ];
    assert.deepEqual(svc.filterHistoryByRetention(records, 'Basic', now).map((r) => r.id), ['10d']);
    assert.deepEqual(svc.filterHistoryByRetention(records, 'Plus', now).map((r) => r.id), ['10d', '60d']);
    assert.deepEqual(svc.filterHistoryByRetention(records, 'Pro', now).map((r) => r.id), ['10d', '60d', '200d']);
});

test('Multi-tenant isolation: Org A usage never affects Org B', () => {
    const svc = new PlanUsageService();
    for (let i = 0; i < 5; i++) svc.assertAndReserveOctSlot('org-A', 'Basic');
    assert.equal(svc.getUsageSnapshot('org-B', 'Basic').octSimulations.usedToday, 0);
});
