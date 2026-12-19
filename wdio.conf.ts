import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { browser } from '@wdio/globals';
import { LEGAL_DOCUMENT_REVISIONS } from './src/types/legal';

const run = process.env.PDF_E2E_RUN;
if (!run) throw new Error('Use npm run test:e2e to build and isolate this test run.');
// Node resolves the installed Electron binary for the host OS/architecture.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary: string = process.env.PDF_E2E_APP_BINARY || require('electron');
const results: Array<{ title: string; passed: boolean; durationMs: number; error?: string }> = [];
// The installed WDIO runtime accepts these ChromeDriver parameters; its public
// Config declarations expose only the shared driver fields.
const driverOptions = {
  allowedIps: ['127.0.0.1', '::1'],
  allowedOrigins: ['http://127.0.0.1', 'http://localhost'],
  logPath: path.join(run, 'chromedriver.log'),
};

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: process.env.PDF_E2E_SUITE === 'readiness' ? [path.join(__dirname, 'e2e/tests/readiness.spec.ts')]
    : process.env.PDF_E2E_SUITE === 'native-dialogs' ? [[path.join(__dirname, 'e2e/tests/basic-workflow.spec.ts'), path.join(__dirname, 'e2e/tests/native-dialogs.spec.ts')]]
    : [[path.join(__dirname, 'e2e/tests/basic-workflow.spec.ts'), path.join(__dirname, 'e2e/tests/complete-workflow.spec.ts')]],
  exclude: [],
  maxInstances: 1,
  capabilities: [
    {
      browserName: 'electron',
      'wdio:electronServiceOptions': {
        appBinaryPath: electronBinary,
        // Set this before native Chromium initialization, rather than relying
        // on ChromeDriver's implicit defaults or the later JS bootstrap.
        appArgs: ['--use-mock-keychain', '--disable-features=UseKeychainKeyProvider',
          ...(process.env.PDF_E2E_APP_BINARY ? [] : [`--app=${path.join(run, 'app')}`])],
      },
      'goog:chromeOptions': { args: [`--user-data-dir=${path.join(run, 'profile')}`], detach: true },
      'wdio:chromedriverOptions': driverOptions,
    },
  ],
  logLevel: 'error',
  bail: 1,
  waitforTimeout: 20000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 0,
  services: ['electron'],
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    timeout: process.env.PDF_E2E_SUITE === 'native-dialogs' ? 300000 : 90000,
    bail: true,
    forbidPending: true,
    forbidOnly: true,
  },
  before: async () => {
    const acknowledgement = await browser.$('[data-testid="legal-acknowledgement"]');
    const continueButton = await browser.$('[data-testid="legal-continue"]');
    await acknowledgement.waitForDisplayed();
    assert.equal(await continueButton.isEnabled(), false);
    if (process.env.PDF_E2E_SUITE === 'readiness') {
      assert.equal(await (await browser.$('[data-testid="upload-zone"]')).isExisting(), false);
      const chooseLanguage = await browser.$('.legal-startup select');
      await chooseLanguage.selectByAttribute('value', 'en');
      for (const [title, file] of [['Terms of Use', 'TERMS_OF_USE.en.md'], ['Privacy Notice', 'PRIVACY.en.md']]) {
        await (await browser.$('button=' + title)).click();
        await (await browser.$('dialog[aria-labelledby="legal-title"]')).waitForDisplayed();
        const source = fs.readFileSync(path.join(__dirname, 'docs', 'legal', file), 'utf8');
        const headings = Array.from(source.matchAll(/^#{1,6}\s+(.+)$/gm), match => match[1].trim());
        const rendered = await browser.execute(() => {
          const article = document.querySelector('dialog[aria-labelledby="legal-title"] .markdown-content');
          if (!article) throw Error('The legal document did not render.');
          return { headings: Array.from(article.querySelectorAll('h1,h2,h3,h4,h5,h6'), element => element.textContent?.trim()),
            tables: article.querySelectorAll('table').length };
        });
        assert.deepEqual(rendered.headings, headings);
        if (file.startsWith('PRIVACY')) assert.equal(rendered.tables, 2);
        await (await browser.$('[aria-label="Close legal document"]')).click();
      }
      await browser.saveScreenshot(path.join(run, 'legal-startup-en.png'));
      await chooseLanguage.selectByAttribute('value', 'zh-Hans');
      await browser.saveScreenshot(path.join(run, 'legal-startup-zh.png'));
    }
    await acknowledgement.click();
    await continueButton.click();
    await acknowledgement.waitForDisplayed({ reverse: true });
    const settings = JSON.parse(fs.readFileSync(path.join(run, 'profile', 'settings.json'), 'utf8'));
    assert.deepEqual(settings._legal_notice, LEGAL_DOCUMENT_REVISIONS);
    if (process.env.PDF_E2E_SUITE === 'readiness') {
      assert.equal(settings.ui_language, 'zh-Hans');
      await (await browser.$('.settings-btn')).click();
      await (await browser.$('button=通用与外观')).click();
      let preference = await browser.$('.settings-dialog .legal-language select');
      await preference.waitForEnabled();
      assert.equal(await preference.getValue(), 'zh-Hans');
      await preference.selectByAttribute('value', 'en');
      const recorded = () => JSON.parse(fs.readFileSync(path.join(run, 'profile', 'settings.json'), 'utf8'));
      await browser.waitUntil(() => recorded().ui_language === 'en');
      await (await browser.$('button=关于与法律')).click();
      await (await browser.$('button=隐私说明')).click();
      const reader = await browser.$('dialog[aria-labelledby="legal-title"]');
      await reader.waitForDisplayed();
      assert.equal(await reader.getAttribute('lang'), 'en');
      await browser.waitUntil(() => browser.execute(() => document.querySelector('dialog[aria-labelledby="legal-title"]')
        ?.getAnimations().every(animation => animation.playState === 'finished') ?? false));
      await browser.saveScreenshot(path.join(run, 'legal-privacy-en.png'));
      await (await reader.$('select')).selectByAttribute('value', 'zh-Hans');
      await (await browser.$('[aria-label="关闭法律文件"]')).click();
      await (await browser.$('button=通用与外观')).click();
      preference = await browser.$('.settings-dialog .legal-language select');
      assert.equal(await preference.getValue(), 'en');
      await preference.selectByAttribute('value', 'system');
      await browser.waitUntil(() => recorded().ui_language === undefined);
      const updated = recorded();
      assert.equal(updated.ui_language, undefined);
      assert.deepEqual(updated._legal_notice, LEGAL_DOCUMENT_REVISIONS);
      await (await browser.$('[aria-label="关闭设置"]')).click();
    }
  },
  afterTest: async (test, context, result) => {
    void context;
    results.push({ title: test.title, passed: result.passed, durationMs: result.duration, error: result.error?.message });
    if (!result.passed) await browser.saveScreenshot(path.join(run, `failure-${results.length}.png`)).catch(() => undefined);
  },
  after: () => {
    fs.writeFileSync(path.join(run, 'test-results.json'), JSON.stringify({ runId: process.env.PDF_E2E_RUN_ID,
      passed: results.filter(result => result.passed).length, failed: results.filter(result => !result.passed).length,
      tests: results }, null, 2));
    // Let WebDriver close its own window/session. The test host quits on the
    // actual window-all-closed event; the runner independently verifies shutdown.
  },
};
