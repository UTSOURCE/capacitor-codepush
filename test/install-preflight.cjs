const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = ts.transpileModule(
    fs.readFileSync(path.join(__dirname, '../src/localPackage.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }
).outputText;

function load(preflightError, computedHash = 'expected-content', nativeError) {
    const effects = [];
    const exports = {};
    const dependencies = {
        '@capacitor/filesystem': { Directory: { Data: 'DATA' } },
        'code-push/script/acquisition-sdk': { AcquisitionStatus: { DeploymentFailed: 'DeploymentFailed' } },
        './codePushUtil': { CodePushUtil: {
            logMessage() {},
            copyUnassignedMembers() {},
            createOperationId: () => 'test-install',
            invokeErrorCallback: (error, callback) => callback(error)
        } },
        './fileUtil': { FileUtil: {
            cleanDataDirectory: async () => 'unzipped',
            deleteDataDirectory: async () => { effects.push('cleanup'); },
            fileExists: async () => false
        } },
        './installMode': { InstallMode: { IMMEDIATE: 0, ON_NEXT_RESTART: 1 } },
        './nativeAppInfo': { NativeAppInfo: {
            getApplicationBuildTime: async () => 'test-build',
            getApplicationVersion: async () => '1.0.0'
        } },
        './nativeCodePushPlugin': { ReportStatus: {UPDATE_ROLLED_BACK: 2}, CodePush: {
            async reportFailed({statusReport, sendNow}) {
                assert.equal(statusReport.status, 2);
                assert.equal(sendNow, true);
                effects.push('failed-report');
            },
            unzip: async () => {},
            getPublicKey: async () => ({ value: null }),
            getPackageHash: async () => ({ value: computedHash }),
            preInstall: async () => {
                effects.push('preflight');
                if (preflightError) throw preflightError;
            },
            install: async options => {
                assert.equal(JSON.parse(options.packageMetadata).localPath, options.startLocation);
                effects.push('install');
                if (nativeError) throw nativeError;
            }
        } },
        './package': { Package: class {} },
        './sdk': { Sdk: { reportStatusDeploy: () => { effects.push('failed-report'); } } }
    };
    vm.runInNewContext(source, {
        exports,
        require(name) {
            assert.ok(dependencies[name], 'Unexpected dependency');
            return dependencies[name];
        }
    });
    const { LocalPackage } = exports;
    LocalPackage.handleDeployment = async () => ({ deployDir: 'target', isDiffUpdate: false });
    const verifyPackage = LocalPackage.prototype.verifyPackage;
    LocalPackage.prototype.verifyPackage = async () => {};
    const pkg = new LocalPackage();
    pkg.packageHash = 'expected-content';
    pkg.deploymentKey = 'fixture';
    pkg.label = 'fixture';
    return { pkg, effects, verifyPackage, dependencies };
}

test('a missing entry point preserves stable metadata and prevents native installation', async () => {
    const error = new Error('Could not find start page in package.');
    const { pkg, effects } = load(error);
    await assert.rejects(pkg.install({ installMode: 0 }), error);
    assert.deepEqual(effects, ['preflight', 'failed-report', 'cleanup']);
});

test('a queue write failure preserves the original install error and still cleans up', async () => {
    const failure = new Error('Invalid entry point.');
    const { pkg, effects, dependencies } = load(failure);
    dependencies['./nativeCodePushPlugin'].CodePush.reportFailed = async () => { throw new Error('storage unavailable'); };
    await assert.rejects(pkg.install({ installMode: 0 }), failure);
    assert.deepEqual(effects, ['preflight', 'cleanup']);
});

test('a valid package passes preflight before the native metadata commit', async () => {
    const { pkg, effects } = load();
    assert.equal(await pkg.install({ installMode: 0 }), 0);
    assert.deepEqual(effects, ['preflight', 'install']);
});

test('immediate installation rejects and cleans the candidate when the native commit fails', async () => {
    const error = new Error('Could not back up update metadata.');
    const { pkg, effects } = load(undefined, undefined, error);
    await assert.rejects(pkg.install({ installMode: 0 }), error);
    await assert.rejects(pkg.install({ installMode: 0 }), error);
    assert.deepEqual(effects, ['preflight', 'install', 'failed-report', 'cleanup',
        'preflight', 'install', 'failed-report', 'cleanup']);
});

test('an unsigned full package with missing or changed content fails integrity verification', async () => {
    const { pkg, verifyPackage } = load(undefined, 'altered-content');
    await assert.rejects(
        verifyPackage.call(pkg, { deployDir: 'target', isDiffUpdate: false }),
        /data integrity check/
    );
});

test('a signature lookup failure releases the install lock and a retry succeeds', {timeout: 2000}, async () => {
    const { pkg, effects, verifyPackage, dependencies } = load();
    pkg.verifyPackage = verifyPackage;
    const files = dependencies['./fileUtil'].FileUtil;
    files.fileExists = async () => { throw new Error('Signature lookup unavailable'); };
    await assert.rejects(pkg.install({installMode: 0}), /Signature lookup unavailable/);
    assert.deepEqual(effects, ['failed-report', 'cleanup']);
    files.fileExists = async () => false;
    assert.equal(await pkg.install({installMode: 0}), 0);
});

test('a configured public key requires a signature matching the verified package', async () => {
    const { pkg, verifyPackage, dependencies } = load();
    const native = dependencies['./nativeCodePushPlugin'].CodePush;
    const files = dependencies['./fileUtil'].FileUtil;
    native.getPublicKey = async () => ({value:'fixture key'});
    const verify = () => verifyPackage.call(pkg, {deployDir:'target', isDiffUpdate:true});
    await assert.rejects(verify(), /required signature/);
    files.fileExists = async () => true;
    files.readFile = async () => 'fixture signature';
    native.decodeSignature = async () => ({value:'different content'});
    await assert.rejects(verify(), /code signing check/);
    native.decodeSignature = async () => ({value:'expected-content'});
    await verify();
});

test('an intact unsigned full package passes integrity verification', async () => {
    const { pkg, verifyPackage } = load();
    await verifyPackage.call(pkg, { deployDir: 'target', isDiffUpdate: false });
});
