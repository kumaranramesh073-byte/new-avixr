import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
    decryptCredentials,
    encryptCredentials,
    sanitizeErrorMessage,
} from '../src/services/credentialVault.js';
import {
    MAX_UPLOAD_BYTES,
    sanitizeFilename,
    validateAndParseTabularBuffer,
} from '../src/services/fileUploadService.js';
import {
    isGoogleOAuthConfigured,
    signOAuthState,
    verifyOAuthState,
} from '../src/services/googleIntegrationService.js';
import { isValidConsentCategory } from '../src/services/consentService.js';

const TEST_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('Credential Vault fails securely when CONNECTOR_ENCRYPTION_KEY is missing or weak', () => {
    const prev = process.env.CONNECTOR_ENCRYPTION_KEY;
    delete process.env.CONNECTOR_ENCRYPTION_KEY;
    try {
        assert.throws(() => encryptCredentials({ token: 'abc' }), /CONNECTOR_ENCRYPTION_KEY/i);
        process.env.CONNECTOR_ENCRYPTION_KEY = 'short-key';
        assert.throws(() => encryptCredentials({ token: 'abc' }), /minimum 32/i);
    } finally {
        if (prev !== undefined) process.env.CONNECTOR_ENCRYPTION_KEY = prev;
        else delete process.env.CONNECTOR_ENCRYPTION_KEY;
    }
});

test('Credential Vault v2 encrypts with random salt/IV, verifies auth tag, and sanitizes secrets', () => {
    const prev = process.env.CONNECTOR_ENCRYPTION_KEY;
    process.env.CONNECTOR_ENCRYPTION_KEY = TEST_KEY;
    try {
        const e1 = encryptCredentials({ access_token: 'tok-1', refresh_token: 'ref-1' });
        const e2 = encryptCredentials({ access_token: 'tok-1', refresh_token: 'ref-1' });
        assert.equal(e1.v, 2);
        assert.equal(e1.alg, 'aes-256-gcm');
        assert.notEqual(e1.salt, e2.salt);
        assert.notEqual(e1.iv, e2.iv);
        assert.deepEqual(decryptCredentials(e1), { access_token: 'tok-1', refresh_token: 'ref-1' });

        // Tampered auth tag must fail
        const tampered = { ...e1, tag: '00'.repeat(16) };
        assert.throws(() => decryptCredentials(tampered));

        const sanitized = sanitizeErrorMessage(
            new Error('Failed https://user:superSecretPass@host.com?refresh_token=abc123 Bearer my.jwt.token')
        );
        assert.equal(sanitized.includes('superSecretPass'), false);
        assert.equal(sanitized.includes('abc123'), false);
        assert.equal(sanitized.includes('my.jwt.token'), false);
    } finally {
        if (prev !== undefined) process.env.CONNECTOR_ENCRYPTION_KEY = prev;
        else delete process.env.CONNECTOR_ENCRYPTION_KEY;
    }
});

test('CSV upload validation parses valid CSV and rejects malicious/binary/oversized files', async () => {
    assert.equal(sanitizeFilename('../../etc/passwd.csv'), 'passwd.csv');

    const validCsv = Buffer.from('department,revenue,quarter\nSales,125000,Q1\nMarketing,45000,Q1\n', 'utf8');
    const parsed = await validateAndParseTabularBuffer(validCsv, 'financials.csv', 'text/csv');
    assert.equal(parsed.ext, '.csv');
    assert.deepEqual(parsed.parsed.columns, ['department', 'revenue', 'quarter']);
    assert.equal(parsed.parsed.rowCount, 2);

    // Binary MZ executable disguised as CSV
    const exeDisguised = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    await assert.rejects(
        () => validateAndParseTabularBuffer(exeDisguised, 'evil.csv', 'text/csv'),
        /binary|non-text/i
    );

    // Unsupported extension
    await assert.rejects(
        () => validateAndParseTabularBuffer(validCsv, 'script.js', 'application/javascript'),
        /Unsupported file extension/i
    );

    // Oversized buffer
    const tooBig = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x41);
    await assert.rejects(
        () => validateAndParseTabularBuffer(tooBig, 'huge.csv', 'text/csv'),
        /exceeds maximum/i
    );
});

test('Excel (.xlsx) upload validation parses real workbook and rejects fake ZIP/XLSX', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Revenue');
    ws.addRow(['Region', 'ARR']);
    ws.addRow(['NA', 500000]);
    ws.addRow(['EU', 320000]);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const parsed = await validateAndParseTabularBuffer(
        xlsxBuf,
        'arr.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    assert.equal(parsed.ext, '.xlsx');
    assert.deepEqual(parsed.parsed.columns, ['Region', 'ARR']);
    assert.equal(parsed.parsed.rowCount, 2);
    assert.deepEqual(parsed.parsed.sheetNames, ['Revenue']);

    // Fake .xlsx without PK ZIP signature
    await assert.rejects(
        () =>
            validateAndParseTabularBuffer(
                Buffer.from('not-a-real-xlsx'),
                'fake.xlsx',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            ),
        /ZIP signature/i
    );
});

test('Google OAuth state HMAC signing rejects tampered state and reports unconfigured honestly', () => {
    const prevKey = process.env.CONNECTOR_ENCRYPTION_KEY;
    const prevId = process.env.GOOGLE_CLIENT_ID;
    process.env.CONNECTOR_ENCRYPTION_KEY = TEST_KEY;
    delete process.env.GOOGLE_CLIENT_ID;
    try {
        assert.equal(isGoogleOAuthConfigured(), false);
        const state = signOAuthState({
            organizationId: 'org-1',
            userId: 'user-1',
            provider: 'google_drive',
        });
        const verified = verifyOAuthState(state);
        assert.equal(verified.organizationId, 'org-1');
        assert.equal(verified.provider, 'google_drive');

        const tampered = state.slice(0, -3) + 'AAA';
        assert.throws(() => verifyOAuthState(tampered), /signature/i);
    } finally {
        if (prevKey !== undefined) process.env.CONNECTOR_ENCRYPTION_KEY = prevKey;
        else delete process.env.CONNECTOR_ENCRYPTION_KEY;
        if (prevId !== undefined) process.env.GOOGLE_CLIENT_ID = prevId;
    }
});

test('Consent category validator accepts known categories and rejects unknown ones', () => {
    assert.equal(isValidConsentCategory('uploaded_files'), true);
    assert.equal(isValidConsentCategory('google_drive'), true);
    assert.equal(isValidConsentCategory('google_sheets'), true);
    assert.equal(isValidConsentCategory('business_dna'), true);
    assert.equal(isValidConsentCategory('unknown_category'), false);
});
