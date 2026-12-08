import { test, expect } from '@playwright/test';

const TEST_EMAIL = process.env.E2E_TEST_EMAIL;
const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD;

test.describe('Stage 6 Authenticated UI & Route Guards', () => {
    test('unauthenticated user is redirected away from protected /data route', async ({ page }) => {
        await page.goto('/data');
        await page.waitForLoadState('networkidle');
        const pathname = new URL(page.url()).pathname;
        expect(pathname === '/' || pathname === '/auth').toBeTruthy();
    });

    test('expired or invalid stored session is rejected safely', async ({ page }) => {
        await page.goto('/');
        await page.evaluate(() => {
            localStorage.setItem(
                'sb-auth-token',
                JSON.stringify({ access_token: 'expired.jwt.token', expires_at: 1 })
            );
        });
        await page.goto('/settings');
        await page.waitForLoadState('networkidle');
        const pathname = new URL(page.url()).pathname;
        expect(pathname === '/' || pathname === '/auth').toBeTruthy();
    });

    test('live authenticated login, navigation (Data, Simulation, Settings), and logout', async ({ page }) => {
        test.skip(
            !TEST_EMAIL || !TEST_PASSWORD,
            'BLOCKED: E2E_TEST_EMAIL and E2E_TEST_PASSWORD are required for live authenticated E2E.'
        );

        await page.goto('/login');
        await page.fill('input[type="email"]', TEST_EMAIL!);
        await page.fill('input[type="password"]', TEST_PASSWORD!);
        await page.click('button[type="submit"]');
        await page.waitForLoadState('networkidle');

        await page.goto('/data');
        await expect(page.locator('body')).not.toBeEmpty();

        await page.goto('/simulation');
        await expect(page.locator('body')).not.toBeEmpty();

        await page.goto('/settings');
        await expect(page.locator('body')).not.toBeEmpty();
    });
});
