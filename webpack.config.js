const path = require('path');
const fs = require('fs');
const CopyWebpackPlugin = require('copy-webpack-plugin');
const { CleanWebpackPlugin } = require('clean-webpack-plugin');
const HtmlWebpackPlugin = require('html-webpack-plugin');

const copyPatterns = [
  {
    from: 'src/weights',
    to: ({ absoluteFilename }) => {
      const rel = path.relative(path.resolve(__dirname, 'src/weights'), absoluteFilename).replace(/\\/g, '/');
      return 'weights/' + (rel.endsWith('.bin') ? rel.slice(0, -4) + '.wsr' : rel);
    },
    noErrorOnMissing: true,
  },
  { from: 'src/img', to: 'img', noErrorOnMissing: true },
];

const wasmCandidates = [
  path.resolve(__dirname, 'node_modules/web-demuxer/dist/wasm-files'),
  path.resolve(__dirname, 'node_modules/web-demuxer/dist'),
];
for (const dir of wasmCandidates) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.wasm'))) {
    copyPatterns.push({
      from: dir,
      to: 'wasm',
      filter: (resourcePath) => resourcePath.endsWith('.wasm'),
      noErrorOnMissing: true,
    });
    break;
  }
}

module.exports = (_env, argv) => {
  const isProd = argv.mode === 'production';

  return {
    entry: './src/index.ts',
    output: {
      path: path.resolve(__dirname, 'dist'),
      filename: 'main.js',
      chunkFilename: '[name].chunk.js',
      publicPath: '/',
      clean: true,
    },
    devtool: isProd ? false : 'source-map',
    module: {
      rules: [
        {
          test: /\.ts$/,
          exclude: /node_modules/,
          use: [
            {
              loader: 'ts-loader',
              options: {
                transpileOnly: true,
              },
            },
          ],
        },
        {
          test: /\.css$/i,
          use: ['style-loader', 'css-loader', 'postcss-loader'],
        },
        {
          test: /\.(woff2?|ttf|eot|svg|png|jpg)$/i,
          type: 'asset/resource',
          generator: {
            filename: 'assets/[name].[hash:8][ext]',
          },
        },
      ],
    },
    plugins: [
      new HtmlWebpackPlugin({
        template: 'src/index.html',
        inject: 'body',
      }),
      new CleanWebpackPlugin({
        cleanStaleWebpackAssets: false,
      }),
      new CopyWebpackPlugin({
        patterns: copyPatterns,
      }),
    ],
    resolve: {
      extensions: ['.ts', '.js', '.css'],
    },
    experiments: {
      asyncWebAssembly: false,
    },
    performance: {
      hints: false,
    },
    devServer: {
      static: {
        directory: path.join(__dirname, 'dist'),
      },
      host: '127.0.0.1',
      port: 8080,
      hot: false,
      liveReload: true,
      compress: true,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
      setupMiddlewares: (middlewares, devServer) => {
        if (devServer.app) {
          devServer.app.use((req, res, next) => {
            if (req.url && req.url.endsWith('.wasm')) {
              res.setHeader('Content-Type', 'application/wasm');
            } else if (req.url && req.url.endsWith('.bin')) {
              res.setHeader('Content-Type', 'application/octet-stream');
            }
            next();
          });
        }
        return middlewares;
      },
    },
  };
};
