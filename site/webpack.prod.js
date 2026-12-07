const { createHash } = require('crypto');
const { readFileSync } = require('fs');
const path = require('path');
const CopyPlugin = require('copy-webpack-plugin');
const WorkboxPlugin = require('workbox-webpack-plugin');
const { merge } = require('webpack-merge');

const common = require('./webpack.common.js');
const pagePlugins = require('./pages.js');
const version = require('./version');

// Each release is built into its own folder, dist/site/<version>/, and every
// URL in it is absolute under /<version>/. The CDK app uploads dist/site/ to
// the bucket as is, and the CloudFront version router serves the active
// release's folder at the site root. CloudFront compresses responses, so
// nothing is pre-compressed here.
const publicPath = `/${version}/`;

// The web push handlers, imported into the Workbox service worker. Copied
// rather than bundled, because a bundled chunk would need webpack's runtime,
// and named by a hash of the result, like the other assets.
const pushWorker = readFileSync(path.resolve(__dirname, 'src/js/push-sw.js'), 'utf-8')
  .replaceAll('__PUBLIC_PATH__', publicPath);
const pushWorkerFile = `assets/push-sw.${createHash('sha256').update(pushWorker).digest('hex').slice(0, 20)}.js`;

module.exports = merge(common({
  outputPath: path.resolve(__dirname, '../dist/site', version),
  publicPath,
}), {
  mode: 'production',
  plugins: [
    ...pagePlugins({ publicPath }),
    new CopyPlugin({
      patterns: [
        { from: './src/js/push-sw.js', to: pushWorkerFile, transform: () => pushWorker },
      ],
    }),
    new WorkboxPlugin.GenerateSW({
      swDest: 'sw.js',
      clientsClaim: true,
      skipWaiting: true,
      importScripts: [`${publicPath}${pushWorkerFile}`],
      maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      runtimeCaching: [
        {
          // Pages come from the network, then the cache, then the offline
          // page. Don't use navigateFallback for this: it serves its page for
          // every navigation, online or not, as it's meant for single-page apps.
          urlPattern: ({ request }) => request.destination === 'document',
          handler: 'NetworkFirst',
          options: {
            cacheName: 'pages',
            networkTimeoutSeconds: 4,
            // Must be a precached URL, which are all under /<version>/
            precacheFallback: { fallbackURL: `${publicPath}offline.html` },
          },
        },
        {
          urlPattern: ({ request }) =>
            request.destination === 'style' ||
            request.destination === 'script' ||
            request.destination === 'worker',
          handler: 'StaleWhileRevalidate',
          options: {
            cacheName: 'static-resources',
          },
        },
        {
          urlPattern: ({ request }) => request.destination === 'image',
          handler: 'CacheFirst',
          options: {
            cacheName: 'images',
            expiration: {
              maxEntries: 60,
              maxAgeSeconds: 30 * 24 * 60 * 60,
            },
          },
        },
        {
          urlPattern: ({ url }) => url.pathname.endsWith('/status'),
          handler: 'NetworkFirst',
          options: {
            cacheName: 'api-status',
            networkTimeoutSeconds: 4,
            expiration: {
              maxEntries: 20,
              maxAgeSeconds: 10 * 60,
            },
          },
        },
      ],
    }),
  ],
  optimization: {
    // Additional production optimizations
    minimize: true,
    concatenateModules: true,
  },
});
