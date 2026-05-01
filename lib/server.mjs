import express from 'express';
import path from 'node:path';
import fs from 'node:fs';

const MIME = {
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/opus',
    '.m4a': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.aac': 'audio/aac',
    '.webm': 'audio/webm',
};

function mimeFor(filePath) {
    return MIME[path.extname(filePath).toLowerCase()]
        || 'application/octet-stream';
}

function streamRange(req, res, filePath) {
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;
    const mime = mimeFor(filePath);

    if (range) {
        const [a, b] = range.replace(/bytes=/, '').split('-');
        const start = parseInt(a, 10);
        const end = b ? parseInt(b, 10) : fileSize - 1;
        res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': mime,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
    }

    res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': mime,
    });
    fs.createReadStream(filePath).pipe(res);
}

function registerPreset(app, presetPath) {
    if (!presetPath) return;
    const name = path.basename(presetPath);
    app.get('/preset.json', (_req, res) => {
        res.json({ url: '/preset.audio', name });
    });
    app.get('/preset.audio', (req, res) => {
        streamRange(req, res, presetPath);
    });
}

export function makeApp({ distDir, presetPath }) {
    const app = express();
    const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'));

    registerPreset(app, presetPath);
    app.use(express.static(distDir));
    app.use((_req, res) => {
        res.type('html').end(indexHtml);
    });
    return app;
}

export function listen(app, port) {
    return new Promise((resolve, reject) => {
        const server = app.listen(port, () => resolve(server));
        server.on('error', reject);
    });
}
