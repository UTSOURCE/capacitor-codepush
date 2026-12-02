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
const stage = fs.mkdtempSync(path.join(os.tmpdir(),'codepush-delta-'));
try {
    fs.mkdirSync(path.join(stage,'public'));
    fs.writeFileSync(path.join(stage,'public/sample.txt'),'added');
    fs.writeFileSync(path.join(stage,'hotcodepush.json'),JSON.stringify({deletedFiles:['public/obsolete.txt']}));
    fs.rmSync(path.join(out,'delta.bin'),{force:true});
    execFileSync('zip',['-qr',path.join(out,'delta.bin'),'hotcodepush.json','public'],{cwd:stage});
} finally { fs.rmSync(stage,{recursive:true,force:true}); }
require('esbuild').buildSync({entryPoints:[path.join(__dirname,'simulator-probe.ts')], bundle:true,
    platform:'browser', format:'iife',target:['chrome80','safari16'],outfile:path.join(out,'simulator-probe.js')});
