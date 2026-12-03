// Generate a disposable Web bundle for the Android and iOS simulator regression.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, {recursive:true});
fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><script src="simulator-probe.js"></script></body></html>');
fs.writeFileSync(path.join(out, 'obsolete.txt'), 'bundled fixture');
const makeKey = () => crypto.generateKeyPairSync('rsa', {modulusLength:2048});
const { publicKey, privateKey } = makeKey();
const exportPublic = key => key.export({type:'spki',format:'pem'});
const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
const signed = encode({alg:'RS256'}) + '.' + encode({contentHash:'fixture'});
fs.writeFileSync(path.join(out,'signature.json'), JSON.stringify({
    publicKey: exportPublic(publicKey), otherKey:exportPublic(makeKey().publicKey),
    signature: signed + '.' + crypto.sign('RSA-SHA256',Buffer.from(signed),privateKey).toString('base64url')
}));
// Exercise both directions of a path type change in the published delta.
fs.writeFileSync(path.join(out, 'help'), 'old file');
fs.mkdirSync(path.join(out, 'news'), {recursive:true});
fs.writeFileSync(path.join(out, 'news/old.txt'), 'old child');
const stage = fs.mkdtempSync(path.join(os.tmpdir(),'codepush-delta-'));
try {
    fs.mkdirSync(path.join(stage,'public'));
    fs.writeFileSync(path.join(stage,'public/sample.txt'),'added');
    fs.mkdirSync(path.join(stage,'public/help'));
    fs.writeFileSync(path.join(stage,'public/help/index.html'),'new child');
    fs.writeFileSync(path.join(stage,'public/news'),'new file');
    fs.writeFileSync(path.join(stage,'hotcodepush.json'),JSON.stringify({deletedFiles:['public/obsolete.txt','public/help','public/news/old.txt']}));
    fs.rmSync(path.join(out,'delta.bin'),{force:true});
    execFileSync('zip',['-qr',path.join(out,'delta.bin'),'hotcodepush.json','public'],{cwd:stage});
} finally { fs.rmSync(stage,{recursive:true,force:true}); }
require('esbuild').buildSync({entryPoints:[path.join(__dirname,'simulator-probe.ts')], bundle:true,
    platform:'browser', format:'iife',target:['chrome80','safari16'],outfile:path.join(out,'simulator-probe.js')});
require('esbuild').buildSync({entryPoints:[process.argv[3]],bundle:true,
    platform:'browser',format:'iife',outfile:path.join(out,'legacy-ready.js')});
if (process.argv[4] === 'legacy') {
    const entry = '<!doctype html><html data-legacy-native="yes"><head><meta charset="utf-8"></head><body><script src="simulator-probe.js"></script></body></html>';
    fs.writeFileSync(path.join(out,'index.html'),entry);
    const full = fs.mkdtempSync(path.join(os.tmpdir(),'codepush-full-'));
    try {
        fs.mkdirSync(path.join(full,'public'));
        const digest = value => crypto.createHash('sha256').update(value).digest('hex');
        const manifest = ['index.html','simulator-probe.js'].map(name => {
            const bytes = fs.readFileSync(path.join(out,name));
            fs.writeFileSync(path.join(full,'public',name),bytes);
            return 'public/'+name+':'+digest(bytes);
        });
        fs.writeFileSync(path.join(out,'full-info.json'),JSON.stringify({hash:digest(JSON.stringify(manifest.sort()))}));
        execFileSync('zip',['-qr',path.join(out,'full.bin'),'public'],{cwd:full});
    } finally { fs.rmSync(full,{recursive:true,force:true}); }
}
