import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const VIEWPORTS = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'desktop', width: 1280, height: 800 },
];

const THEMES = ['light', 'dark'];

const ROUTES = [
  { path: '/', name: 'home' },
  { path: '/submissions', name: 'submissions-list' },
  { path: '/submissions/0192f0a0-0000-0000-0000-000000000001', name: 'submission-pending' },
  { path: '/submissions/0192f0a0-0000-0000-0000-000000000002', name: 'submission-verified' },
  { path: '/submissions/0192f0a0-0000-0000-0000-000000000003', name: 'submission-slashed' },
  { path: '/submissions/new', name: 'submission-new' },
  { path: '/reexecutors', name: 'reexecutors-list' },
  { path: '/reexecutors/0192f0a0-0000-0000-0000-000000000001', name: 'reexecutor-detail' },
  { path: '/reexecutors/register', name: 'reexecutor-register' },
  { path: '/challenges', name: 'challenges' },
  { path: '/reports', name: 'reports' },
  { path: '/taxonomy', name: 'taxonomy' },
  { path: '/404', name: 'not-found' },
};

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test.describe(`${viewport.name} / ${theme}`, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      test.beforeEach(async ({ page }) => {
        await page.emulateMedia({ colorScheme: theme });
      });

      for (const route of ROUTES) {
        test(`${route.name}`, async ({ page }) => {
          await page.goto(route.path, { waitUntil: 'networkidle' });

          // Check for console errors
          const consoleErrors = [];
          page.on('console', msg => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
          });

          // Check for horizontal overflow
          const overflow = await page.evaluate(() => {
            return document.documentElement.scrollWidth > window.innerWidth;
          });
          expect(overflow).toBeFalsy();

          // Run axe accessibility check
          const axeResults = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
            .analyze();

          const seriousCriticalViolations = axeResults.violations.filter(
            v => v.impact === 'serious' || v.impact === 'critical'
          );
          expect(seriousCriticalViolations).toHaveLength(0);

          // Check for console errors
          expect(consoleErrors).toHaveLength(0);
        });
      });
    });
  }
});