import type { Configuration } from 'webpack';
import { DefinePlugin } from 'webpack';

import { rules } from './webpack.rules';
import { plugins } from './webpack.plugins';
import { PdfAssetsPlugin } from './webpack.pdf-assets';

export const rendererConfig: Configuration = {
  module: {
    rules: [...rules, { test: /\.css$/, use: ['style-loader', 'css-loader'] }],
  },
  plugins: [
    ...plugins,
    // Resolve module URLs in the browser without embedding PDF.js's build path.
    new DefinePlugin({ 'import.meta.url': 'document.baseURI' }),
    new PdfAssetsPlugin(),
  ],
  resolve: {
    extensions: ['.js', '.ts', '.jsx', '.tsx', '.css'],
  },
};
