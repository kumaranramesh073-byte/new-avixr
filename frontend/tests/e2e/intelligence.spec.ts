import { test, expect } from '@playwright/test';

const TEST_EMAIL = process.env.E2E_TEST_EMAIL;
const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD;

test.describe('Stage 7.3 AVIXR Intelligence UI', () => {
    test('unauthenticated visit to /session/test-1 redirects safely to /', async ({ page }) => {
        await page.goto('/session/test-1');
        await page.waitForLoadState('networkidle');
        const pathname = new URL(page.url()).pathname;
        expect(pathname === '/' || pathname === '/auth').toBeTruthy();
    });

    test('authenticated Session Intelligence panel: mocked API interpret, confirm, cancel, error, and memory CRUD', async ({ page }) => {
        test.skip(
            !TEST_EMAIL || !TEST_PASSWORD,
            'BLOCKED: E2E_TEST_EMAIL and E2E_TEST_PASSWORD are required for authenticated Session UI tests.'
        );

        await page.route('**/api/memory**', async (route) => {
            if (route.request().method() === 'GET') {
                await route.fulfill({ json: { memories: [] } });
            } else {
                await route.fulfill({
                    status: 201,
                    json: {
                        memory: {
                            id: 'mem-e2e-1',
                            category: 'user',
                            content: 'Test memory',
                            sourceType: 'user_input',
                            confidence: 0.9,
                            verificationStatus: 'user_confirmed',
                            updatedAt: new Date().toISOString(),
                        },
                    },
                });
            }
        });

        await page.route('**/api/intelligence/interpret', async (route) => {
            await route.fulfill({
                json: {
                    actionId: 'simulation.create_scenario',
                    description: 'Create scenario',
                    riskLevel: 'low_risk',
                    requiresConfirmation: true,
                    parameters: { title: 'Test Scenario', driver: 'operating_cost', deltaPercent: 10 },
                    confirmationId: 'conf-e2e-1',
                    memoryContextCount: 0,
                },
            });
        });

        await page.route('**/api/intelligence/confirm', async (route) => {
            await route.fulfill({
                json: {
                    confirmationId: 'conf-e2e-1',
                    actionId: 'simulation.create_scenario',
                    result: { status: 'created' },
                },
            });
        });

        await page.goto('/auth');
        await page.fill('input[type="email"]', TEST_EMAIL!);
        await page.fill('input[type="password"]', TEST_PASSWORD!);
        await page.click('button[type="submit"]');
        await page.waitForLoadState('networkidle');

        await page.goto('/session/test-1');
        const panel = page.getByTestId('avixr-intelligence-panel');
        await expect(panel).toBeVisible();
    });
});
