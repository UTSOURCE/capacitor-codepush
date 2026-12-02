const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { AcquisitionManager } = require('code-push/script/acquisition-sdk');

const source = ts.transpileModule(
    fs.readFileSync(path.join(__dirname, '../src/sdk.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }
).outputText;
const prefix = 'codepush.pendingDownload.';
const pkg = { deploymentKey: 'test-deployment', label: 'v1' };
const receiptKey = prefix + JSON.stringify([pkg.deploymentKey, pkg.label]);
const settle = () => new Promise(resolve => setImmediate(resolve));

function storage() {
    const data = {};
    Object.defineProperties(data, {
        setItem: { value: (key, value) => { data[key] = value; } },
        removeItem: { value: key => { delete data[key]; } }
    });
    return data;
}

function load(localStorage, respond = callback => callback(null, { statusCode: 200, body: '' })) {
    const requests = [];
    const exports = {};
    class HttpRequester {
        request(verb, url, body, callback) {
            requests.push(JSON.parse(body));
            respond(callback);
        }
    }
    const dependencies = {
        'code-push/script/acquisition-sdk': { AcquisitionManager },
        './httpRequester': { HttpRequester },
        './nativeAppInfo': { NativeAppInfo: {
            getServerURL: async () => 'https://test.invalid/',
            getApplicationVersion: async () => '1.0.0',
            getDeploymentKey: async () => pkg.deploymentKey
        } },
        '@capacitor/device': { Device: { getId: async () => ({ identifier: 'test-client' }) } }
    };
    vm.runInNewContext(source, {
        exports,
        window: { localStorage },
        require(name) {
            assert.ok(dependencies[name], 'Unexpected dependency');
            return dependencies[name];
        }
    });
    return { sdk: exports.Sdk, requests };
}

test('persists before sending and retries a failed receipt after a WebView restart', async () => {
    const data = storage();
    const first = load(data, callback => {
        assert.equal(data[receiptKey], '1');
        callback(null, { statusCode: 503, body: '' });
    });
    first.sdk.queueDownloadReport(pkg);
    assert.equal(data[receiptKey], '1');
    await settle();
    assert.equal(first.requests.length, 1);
    assert.equal(data[receiptKey], '1');

    const restarted = load(data);
    restarted.sdk.retryDownloadReports();
    await settle();
    assert.equal(restarted.requests.length, 1);
    assert.deepEqual(restarted.requests[0], {
        client_unique_id: 'test-client', deployment_key: pkg.deploymentKey, label: pkg.label
    });
    assert.equal(data[receiptKey], undefined);
    restarted.sdk.retryDownloadReports();
    await settle();
    assert.equal(restarted.requests.length, 1);
});

test('coalesces concurrent ready notifications until the report completes', async () => {
    const data = storage();
    let finish;
    const { sdk, requests } = load(data, callback => { finish = callback; });
    sdk.queueDownloadReport(pkg);
    sdk.retryDownloadReports();
    sdk.retryDownloadReports();
    await settle();
    assert.equal(requests.length, 1);
    finish(null, { statusCode: 200, body: '' });
    await settle();
    assert.equal(data[receiptKey], undefined);
});

test('the initial receipt settles and clears storage before download can finish', async () => {
    const data = storage();
    let finish;
    const { sdk } = load(data, callback => { finish = callback; });
    let downloadFinished = false;
    const pending = sdk.queueDownloadReport(pkg).then(() => { downloadFinished = true; });
    await settle();
    assert.equal(downloadFinished, false);
    assert.equal(data[receiptKey], '1');
    finish(null, { statusCode: 200, body: '' });
    await pending;
    assert.equal(downloadFinished, true);
    assert.equal(data[receiptKey], undefined);
    const restarted = load(data);
    restarted.sdk.retryDownloadReports();
    await settle();
    assert.equal(restarted.requests.length, 0);
});

test('a malformed receipt does not block valid pending reports', async () => {
    const data = storage();
    data[prefix + 'invalid-json'] = '1';
    data[prefix + JSON.stringify(['', 'v2'])] = '1';
    data[receiptKey] = '1';
    const { sdk, requests } = load(data);
    assert.doesNotThrow(() => sdk.retryDownloadReports());
    await settle();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].label, 'v1');
});

test('blocked storage still allows immediate reporting and startup', async () => {
    const blocked = new Proxy({}, {
        get() { throw new Error('Storage unavailable'); },
        ownKeys() { throw new Error('Storage unavailable'); }
    });
    const { sdk, requests } = load(blocked);
    assert.doesNotThrow(() => sdk.queueDownloadReport(pkg));
    assert.doesNotThrow(() => sdk.retryDownloadReports());
    await settle();
    assert.equal(requests.length, 1);
});
