const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function moduleExports(file, dependencies, controller = AbortController) {
    const filename = path.join(__dirname, '../src', file + '.ts');
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 }
    });
    const exports = {};
    vm.runInNewContext(outputText, {
        exports, window: {}, AbortController: controller, DOMException, setTimeout, clearTimeout,
        require(name) {
            assert.ok(dependencies[name], 'Unexpected dependency: ' + name);
            return dependencies[name];
        }
    });
    return exports;
}

const { SyncStatus } = moduleExports('syncStatus', {});
const { InstallMode } = moduleExports('installMode', {});

function loadSync(dialog = {}, pending = false, dependencies = {}) {
    const log = [];
    const { codePush } = moduleExports('codePush', {
        'code-push/script/acquisition-sdk': {},
        '@capacitor/dialog': { Dialog: dialog },
        './codePushUtil': { CodePushUtil: {
            logMessage() {},
            logError(message, error) { log.push(error); },
            copyUnassignedMembers(source, target) {
                for (const key of Object.keys(source)) if (target[key] == null) target[key] = source[key];
            }
        } },
        './installMode': { InstallMode },
        './localPackage': {},
        './nativeAppInfo': { NativeAppInfo: { isPendingUpdate: async () => pending } },
        './nativeCodePushPlugin': {},
        './remotePackage': {},
        './sdk': {},
        './syncStatus': { SyncStatus },
        ...dependencies
    });
    codePush.notifyApplicationReady = async () => {};
    return { codePush, log };
}

test('same-label failures are sent and acknowledged only after success, including concurrent retries', async () => {
    const events = [];
    let reply;
    const { codePush } = loadSync({}, false, {
        'code-push/script/acquisition-sdk': { AcquisitionStatus: { DeploymentFailed:'failed', DeploymentSucceeded:'succeeded' } },
        './nativeCodePushPlugin': { ReportStatus: {STORE_VERSION:0, UPDATE_CONFIRMED:1, UPDATE_ROLLED_BACK:2}, CodePush:{
            async reportSucceeded() { events.push('ack'); },
            async reportFailed() { events.push('queued'); }
        }},
        './sdk': { Sdk: { async reportStatusDeploy(pkg, status, key, previous, previousKey, done) {
            events.push(status); reply = done;
        }}}
    });
    const args = ['v1','1.0','fixture','v1','fixture'];
    const first = codePush.reportStatus(2, ...args);
    await codePush.reportStatus(2, ...args);
    assert.deepEqual(events, ['failed']);
    reply(new Error('offline'));
    await first;
    assert.deepEqual(events, ['failed','queued']);
    const retry = codePush.reportStatus(2, ...args);
    reply(null);
    await retry;
    await codePush.reportStatus(1, ...args);
    assert.deepEqual(events, ['failed','queued','failed','ack','ack']);
});

test('a pending deferred install survives a second sync', async () => {
    const { codePush } = loadSync({}, true);
    codePush.checkForUpdate = () => { throw new Error('unexpected update check'); };
    assert.equal(await codePush.sync(), SyncStatus.UPDATE_INSTALLED);
});

test('sync isolates a throwing status callback and rejects overlapping sync calls', async () => {
    const { codePush, log } = loadSync();
    const statuses = [];
    const error = new Error('App callback failed.');
    codePush.checkForUpdate = success => success(null);
    const first = codePush.sync({ onSyncStatusChanged(status) {
        statuses.push(status);
        throw error;
    } });
    assert.equal(await codePush.sync(), SyncStatus.IN_PROGRESS);
    assert.equal(await first, SyncStatus.UP_TO_DATE);
    assert.equal(await codePush.sync(), SyncStatus.UP_TO_DATE);
    assert.deepEqual(statuses, [SyncStatus.CHECKING_FOR_UPDATE, SyncStatus.UP_TO_DATE]);
    assert.deepEqual(log, [error, error]);
});

test('a rejected installation reports ERROR and the next sync can install', async () => {
    const { codePush } = loadSync();
    let attempts = 0;
    const states = [];
    const local = { install: async () => {
        if (++attempts === 1) throw new Error('Signature lookup unavailable');
        return InstallMode.IMMEDIATE;
    } };
    codePush.checkForUpdate = success => success({download: async () => local});
    const options = {updateDialog: false, onSyncStatusChanged: status => states.push(status)};
    await assert.rejects(codePush.sync(options), /Signature lookup unavailable/);
    assert.equal(states.pop(), SyncStatus.ERROR);
    assert.equal(await codePush.sync(options), SyncStatus.UPDATE_INSTALLED);
});

test('native ready and dialog failures settle sync and release the lock', async () => {
    const failure = new Error('Native call failed.');
    const { codePush, log } = loadSync({ confirm: async () => { throw failure; } });
    codePush.notifyApplicationReady = async () => { throw failure; };
    await assert.rejects(codePush.sync(), failure);
    codePush.notifyApplicationReady = async () => {};
    codePush.checkForUpdate = success => success({ isMandatory: false });
    const callbackError = new Error('App error handler failed.');
    await assert.rejects(codePush.sync({ updateDialog: true, onSyncError: async () => { throw callbackError; } }), failure);
    assert.ok(log.includes(callbackError));
    codePush.checkForUpdate = success => success(null);
    assert.equal(await codePush.sync(), SyncStatus.UP_TO_DATE);
});

function loadDownloads(controller) {
    let nextId = 0;
    const transfers = new Map();
    const progressListeners = new Set();
    const { RemotePackage } = moduleExports('remotePackage', {
        '@capacitor/filesystem': { Directory: {}, Filesystem: {} },
        './codePushUtil': { CodePushUtil: { createOperationId: () => String(++nextId), logMessage() {} } },
        './localPackage': { LocalPackage: class {} },
        './nativeAppInfo': { NativeAppInfo: { isFailedUpdate: async () => false } },
        './nativeCodePushPlugin': { CodePush: {
            async addListener(eventName, listener) {
                progressListeners.add(listener);
                return { async remove() { progressListeners.delete(listener); } };
            },
            downloadUpdate: ({ id }) => new Promise((resolve, reject) => { transfers.set(id, { resolve, reject }); }),
            async cancelDownload({ id }) { transfers.get(id)?.reject(new Error('Cancelled at the transport.')); }
        } },
        './package': { Package: class {} },
        './sdk': { Sdk: { queueDownloadReport: async () => {} } }
    }, controller);
    const newPackage = () => Object.assign(new RemotePackage(), { downloadUrl: 'https://example.invalid' });
    return { transfers, progressListeners, newPackage };
}

test('parallel downloads isolate paths and progress, and cancellation leaves the other download running', async () => {
    const { transfers, progressListeners, newPackage } = loadDownloads();
    const first = newPackage();
    const second = newPackage();
    const progress = [];
    const cancelled = first.download(event => progress.push(['first', event.receivedBytes]));
    const completed = second.download(event => progress.push(['second', event.receivedBytes]));
    await assert.rejects(first.download(), /already downloading/);
    assert.deepEqual([...transfers.keys()], ['1', '2']);
    for (const listener of progressListeners) listener({ id: '2', receivedBytes: 2, totalBytes: 3 });
    assert.deepEqual(progress, [['second', 2]]);
    const cancelledCheck = assert.rejects(cancelled, { name: 'AbortError' });
    await first.abortDownload();
    await cancelledCheck;
    transfers.get('2').resolve({ value: 'file:///cache/codepush/2.zip' });
    assert.equal((await completed).localPath, 'file:///cache/codepush/2.zip');
    assert.equal(progressListeners.size, 0);
});

test('an immediate cancellation stops the download before registering a transfer', async () => {
    const { transfers, progressListeners, newPackage } = loadDownloads();
    const update = newPackage();
    const result = update.download(() => {});
    const cancelled = assert.rejects(result, { name: 'AbortError' });
    await update.abortDownload();
    await cancelled;
    assert.equal(transfers.size, 0);
    assert.equal(progressListeners.size, 0);
});

test('WebViews with only the original AbortSignal API can download and cancel', async () => {
    class LegacyController extends AbortController {
        constructor() {
            super();
            Object.defineProperties(this.signal, { throwIfAborted: { value: undefined }, reason: { value: undefined } });
        }
    }
    const { transfers, newPackage } = loadDownloads(LegacyController);
    const first = newPackage();
    const ok = first.download();
    transfers.get('1').resolve({ value: 'file:///cache/codepush/1.zip' });
    assert.equal((await ok).localPath, 'file:///cache/codepush/1.zip');
    const second = newPackage();
    const stopped = assert.rejects(second.download(), { name: 'AbortError' });
    await second.abortDownload();
    await stopped;
});
