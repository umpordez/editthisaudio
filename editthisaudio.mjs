#!/usr/bin/env node

import open from 'open';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import logger from './lib/logger.mjs';
import { makeApp, listen } from './lib/server.mjs';
import { showBanner, showHelp, showVersion, palette } from './lib/banner.mjs';

const require = createRequire(import.meta.url);
const { version } = require('./package.json');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const DEFAULT_PORT = 5757;

const { green, cyan, dim } = palette;

function parseArgs(argv) {
    const out = { port: DEFAULT_PORT, uiPort: null, file: null, open: true };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--help' || a === '-h') return { help: true };
        if (a === '--version' || a === '-v') return { version: true };
        if (a === '--port' || a === '-p') {
            out.port = parseInt(argv[++i], 10) || out.port;
            continue;
        }
        if (a === '--ui-port') {
            out.uiPort = parseInt(argv[++i], 10) || out.uiPort;
            continue;
        }
        if (a === '--no-open') { out.open = false; continue; }
        if (!a.startsWith('-') && !out.file) { out.file = a; continue; }
        logger.error(`Unknown argument: ${a}`);
        process.exit(1);
    }
    if (out.uiPort === null) out.uiPort = out.port;
    return out;
}

function resolvePresetPath(file) {
    if (!file) return null;
    const fp = path.resolve(file);
    if (!fs.existsSync(fp)) {
        logger.error(`File not found: ${fp}`);
        process.exit(1);
    }
    return fp;
}

async function startServer(port, label, presetPath) {
    try {
        const app = makeApp({ distDir: DIST_DIR, presetPath });
        return await listen(app, port);
    } catch (err) {
        if (err.code === 'EADDRINUSE') {
            logger.error(`${label} port ${port} is already in use`);
        } else {
            logger.error(err);
        }
        process.exit(1);
    }
}

function logRunning({ port, uiPort, presetPath }) {
    showBanner();
    console.log(`  ${green('▶')} ui      ${cyan('http://localhost:' + uiPort)}`);
    if (port !== uiPort) {
        console.log(`  ${green('▶')} server  ${cyan('http://localhost:' + port)}`);
    }
    if (presetPath) {
        console.log(`  ${dim('preloading:')} ${cyan(path.basename(presetPath))}`);
    }
    console.log(`  ${dim('Ctrl+C to stop')}`);
    console.log('');
}

const args = parseArgs(process.argv.slice(2));

if (args.help) { showHelp({ defaultPort: DEFAULT_PORT }); process.exit(0); }
if (args.version) { showVersion(version); process.exit(0); }

if (!fs.existsSync(DIST_DIR)) {
    logger.error(
        `Build output not found at ${DIST_DIR}. Run 'npm run build' first.`,
    );
    process.exit(1);
}

const presetPath = resolvePresetPath(args.file);

await startServer(args.port, 'server', presetPath);
if (args.uiPort !== args.port) {
    await startServer(args.uiPort, 'ui', presetPath);
}

logRunning({ port: args.port, uiPort: args.uiPort, presetPath });

if (args.open) {
    open(`http://localhost:${args.uiPort}`).catch(() => {});
}
