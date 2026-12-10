import fs from 'node:fs';
import path from 'node:path';
import type { Configuration } from 'webpack';
import { DefinePlugin } from 'webpack';

import { rules } from './webpack.rules';
import { plugins } from './webpack.plugins';
import { RELEASES_PAGE_URL, TENCENT_RELEASES_PAGE_URL } from './src/types/updates';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { contract } = require('./scripts/backend-contract.cjs') as {
  contract(root: string): { protocol: number; appVersion: string; sourceSha256: string };
};
export const backendContract = contract(__dirname);

const testBuild = process.env.PDF_E2E_BUILD === 'true';
function readUpdateTrust() {
  if (testBuild) {
    const testTrustPath = path.join(__dirname, '.project-state', 'trusted-update-test.json');
    return fs.existsSync(testTrustPath) ? JSON.parse(fs.readFileSync(testTrustPath, 'utf8')) : null;
  }
  const releaseRootPath = path.join(__dirname, 'assets', 'trusted-update-root.json');
  if (!fs.existsSync(releaseRootPath)) return null;
  return {
    bootstrapRoot: fs.readFileSync(releaseRootPath, 'utf8'),
    sources: [
      { id: 'github', metadataBaseUrl: 'https://raw.githubusercontent.com/WaterGauge/redactera-updates/main/metadata/',
        assetsBaseUrl: `${RELEASES_PAGE_URL}/download/` },
      { id: 'tencent', metadataBaseUrl: 'https://cnb.cool/redactera/mirror/-/git/raw/main/metadata/',
        assetsBaseUrl: `${TENCENT_RELEASES_PAGE_URL}/download/` },
    ],
  };
}

export const mainConfig: Configuration = {
  /**
   * This is the main entry point for your application, it's the first file
   * that runs in the main process.
   */
  entry: testBuild ? './e2e/support/packaged-entry.cjs' : './src/index.ts',
  // Put your normal webpack config below here
  module: {
    rules,
  },
  plugins: [...plugins, new DefinePlugin({
    __BACKEND_SOURCE_SHA256__: JSON.stringify(backendContract.sourceSha256),
    __DESKTOP_UPDATE_TRUST__: JSON.stringify(readUpdateTrust()),
  })],
  resolve: {
    extensions: ['.js', '.ts', '.jsx', '.tsx', '.css', '.json'],
  },
};
