import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BillingService,
    BillingServiceError,
    InMemoryBillingStore,
    computeGstBreakdown,
} from '../src/services/billingService.js';
import {
    WebPushService,
    InMemoryNotificationStore,
} from '../src/services/webPushService.js';

test('Phase 10C & 10D Billing & GST Invoices: validation, intra/inter-state GST, immutable snapshots, and tenant isolation', async () => {
    const billing = new BillingService(new InMemoryBillingStore());

    // Invalid GSTIN rejected
    await assert.rejects(
        () =>
            billing.saveBillingAddress('org-1', 'user-1', {
                billingName: 'AVIXR Customer',
                addressLine1: '100 MG Road',
                city: 'Bengaluru',
                state: 'Karnataka',
                postalCode: '560001',
                gstin: 'BADGSTIN',
            }),
        (err: unknown) => err instanceof BillingServiceError && err.code === 'INVALID_GSTIN'
    );

    // Valid address saved (Karnataka -> intra-state CGST + SGST)
    const addr = await billing.saveBillingAddress('org-1', 'user-1', {
        billingName: 'AVIXR Customer',
        companyName: 'Acme Pvt Ltd',
        billingEmail: 'billing@acme.test',
        phone: '+919999999999',
        addressLine1: '100 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        gstin: '29ABCDE1234F1Z5',
    });

    const inv = await billing.generateGstInvoice('org-1', 'user-1', {
        transactionId: 'tx_test_1',
        planCode: 'basic_monthly',
        totalPaise: 149900,
        addressId: addr.id,
    });
    assert.ok(inv.invoiceNumber.startsWith('INV-'));
    assert.ok(inv.cgstPaise > 0 && inv.sgstPaise > 0 && inv.igstPaise === 0);
    assert.equal(inv.subtotalPaise + inv.cgstPaise + inv.sgstPaise, 149900);

    // Idempotent per transaction
    const invDup = await billing.generateGstInvoice('org-1', 'user-1', {
        transactionId: 'tx_test_1',
        planCode: 'basic_monthly',
        totalPaise: 149900,
    });
    assert.equal(invDup.id, inv.id);

    // Updating address does NOT mutate historical invoice snapshot
    await billing.saveBillingAddress('org-1', 'user-1', {
        id: addr.id,
        billingName: 'Updated Name',
        addressLine1: '200 New Road',
        city: 'Mumbai',
        state: 'Maharashtra',
        postalCode: '400001',
    });
    const fetchedInv = await billing.getInvoice(inv.id, 'org-1');
    assert.equal(fetchedInv.billingSnapshot.billingName, 'AVIXR Customer');
    assert.equal(fetchedInv.billingSnapshot.city, 'Bengaluru');

    // Inter-state GST (Maharashtra -> IGST)
    const interState = computeGstBreakdown(399900, 'Maharashtra');
    assert.equal(interState.cgstPaise, 0);
    assert.equal(interState.sgstPaise, 0);
    assert.ok(interState.igstPaise > 0);
    assert.equal(interState.subtotalPaise + interState.igstPaise, 399900);

    // Cross-tenant isolation
    await assert.rejects(
        () => billing.getInvoice(inv.id, 'org-2'),
        (err: unknown) => err instanceof BillingServiceError && err.code === 'INVOICE_NOT_FOUND'
    );
});

test('Phase 9 Web Push & 30-Min Critical SOS Escalation: subscribe, deduplicate, acknowledge, and escalate after 30 mins', async () => {
    const push = new WebPushService(new InMemoryNotificationStore());

    await push.subscribe('org-1', 'admin-1', 'admin', {
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        keys: { p256dh: 'p256dh-mock', auth: 'auth-mock' },
    });

    const thirtyFiveMinAgo = new Date(Date.now() - 35 * 60 * 1000).toISOString();
    const dispatched = await push.dispatchAlert('org-1', {
        dedupKey: 'sos-1',
        severity: 'critical_sos',
        targetRole: 'admin',
        title: 'Supply Chain Critical Disruption',
        message: 'Tier-1 supplier halted.',
        backupContactUserId: 'backup-exec-1',
        createdAt: thirtyFiveMinAgo,
    });
    assert.equal(dispatched.deduplicated, false);
    assert.equal(dispatched.deliveredTargets, 1);

    // Duplicate alert suppressed
    const dup = await push.dispatchAlert('org-1', {
        dedupKey: 'sos-1',
        severity: 'critical_sos',
        targetRole: 'admin',
        title: 'Duplicate',
        message: 'Duplicate',
    });
    assert.equal(dup.deduplicated, true);

    // 30-min escalation triggers for unacknowledged critical_sos
    const esc = await push.runEscalationSweep('org-1');
    assert.equal(esc.escalatedCount, 1);
    assert.equal(esc.escalatedIds[0], dispatched.alert.id);

    // Second sweep does not re-escalate
    const esc2 = await push.runEscalationSweep('org-1');
    assert.equal(esc2.escalatedCount, 0);
});
