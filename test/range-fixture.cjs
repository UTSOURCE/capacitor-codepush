// Standalone HTTP fixture for native download tests. Bind only to loopback.
if (require.main === module && process.argv[2]) {
    const http = require('node:http');
    const body = Buffer.from(Array.from({ length: 65536 }, (_, i) => i % 251));
    const attempts = new Map();
    const iosBody = Buffer.alloc(2 * 1024 * 1024);
    for (let i = 0; i < iosBody.length; i++) iosBody[i] = i % 251;
    const handler = (req, res) => {
        const name = req.url.slice(1);
        const attempt = (attempts.get(name) || 0) + 1;
        attempts.set(name, attempt);
        res.setHeader('ETag', '"fixture-1"');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Last-Modified', 'Mon, 01 Jun 2026 08:00:00 GMT');
        if (name === 'ios-resume' || name === 'ios-ignore') {
            if (attempt === 1) {
                res.writeHead(200, { 'Content-Length': iosBody.length });
                res.write(iosBody.subarray(0, 512 * 1024));
                setTimeout(() => res.destroy(), 700);
                return;
            }
            const range = /^bytes=(\d+)-$/.exec(req.headers.range || '');
            const offset = range ? Number(range[1]) : 0;
            if (offset < 1 || offset > 512 * 1024) return res.writeHead(409).end();
            if (name === 'ios-ignore') return res.writeHead(200, { 'Content-Length': iosBody.length }).end(iosBody);
            res.writeHead(206, { 'Content-Length': iosBody.length - offset,
                'Content-Range': 'bytes ' + offset + '-' + (iosBody.length - 1) + '/' + iosBody.length });
            return res.end(iosBody.subarray(offset));
        }
        if (attempt === 1) {
            res.writeHead(200, { 'Content-Length': body.length });
            res.write(body.subarray(0, 16384));
            setTimeout(() => res.destroy(), 150);
            return;
        }
        if (attempt === 2) {
            if (name === 'cancelled' && !req.headers.range) return res.writeHead(200, { 'Content-Length': body.length }).end(body);
            if (name === 'cancelled') return res.writeHead(409).end();
            if (req.headers.range !== 'bytes=16384-' || req.headers['if-range'] !== '"fixture-1"') {
                res.writeHead(409).end();
                return;
            }
            if (name === 'unsatisfiable') return res.writeHead(416).end();
            if (name === 'changed') res.setHeader('ETag', '"fixture-2"');
            if (name === 'resume' || name === 'invalid') {
                const start = name === 'resume' ? 16384 : 16000;
                res.writeHead(206, { 'Content-Length': body.length - start, 'Content-Range': 'bytes ' + start + '-65535/65536' });
                return res.end(body.subarray(start));
            }
        } else if (!['invalid', 'unsatisfiable'].includes(name) || attempt !== 3 || req.headers.range) {
            return res.writeHead(409).end();
        }
        res.writeHead(200, { 'Content-Length': body.length }).end(body);
    };
    const fs = require('node:fs');
    const server = process.argv[3] ? require('node:https').createServer({
        key: fs.readFileSync(process.argv[3]), cert: fs.readFileSync(process.argv[4])
    }, handler) : http.createServer(handler);
    server.listen(Number(process.argv[2]), '127.0.0.1', () => console.log(server.address().port));
}
