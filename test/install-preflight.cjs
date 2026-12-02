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

function load(preflightError, computedHash = 'expected-content') {
    const effects = [];
    const exports = {};
    const dependencies = {
        '@capacitor/filesystem': { Directory: { Data: 'DATA' } },
        'code-push/script/acquisition-sdk': { AcquisitionStatus: { DeploymentFailed: 'DeploymentFailed' } },
        './codePushUtil': { CodePushUtil: {
            logMessage() {},
            copyUnassignedMembers() {},
            invokeErrorCallback: (error, callback) => callback(error)
        } },
        './fileUtil': { FileUtil: {
            cleanDataDirectory: async () => 'unzipped',
            fileExists: async () => false
        } },
        './installMode': { InstallMode: { IMMEDIATE: 0, ON_NEXT_RESTART: 1 } },
        './nativeAppInfo': { NativeAppInfo: { isPendingUpdate: async () => false } },
        './nativeCodePushPlugin': { CodePush: {
            unzip: async () => {},
            getPublicKey: async () => ({ value: null }),
            getPackageHash: async () => ({ value: computedHash }),
            preInstall: async () => {
                effects.push('preflight');
                if (preflightError) throw preflightError;
            },
            install: async () => { effects.push('install'); }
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
    LocalPackage.getCurrentOrDefaultPackage = async () => ({});
    LocalPackage.backupPackageInformationFile = async () => { effects.push('backup'); };
    const verifyPackage = LocalPackage.prototype.verifyPackage;
    LocalPackage.prototype.verifyPackage = async () => {};
    LocalPackage.prototype.writeNewPackageMetadata = async () => { effects.push('metadata'); };
    const pkg = new LocalPackage();
    pkg.packageHash = 'expected-content';
    return { pkg, effects, verifyPackage };
}

test('a missing entry point preserves stable metadata and prevents native installation', async () => {
    const error = new Error('Could not find start page in package.');
    const { pkg, effects } = load(error);
    await assert.rejects(pkg.install({ installMode: 0 }), error);
    assert.deepEqual(effects, ['preflight', 'failed-report']);
});

test('a valid package passes preflight before backup, metadata replacement and installation', async () => {
    const { pkg, effects } = load();
    assert.equal(await pkg.install({ installMode: 0 }), 0);
    assert.deepEqual(effects, ['preflight', 'backup', 'metadata', 'install']);
});

test('an unsigned full package with missing or changed content fails integrity verification', async () => {
    const { pkg, verifyPackage } = load(undefined, 'altered-content');
    await assert.rejects(
        verifyPackage.call(pkg, { deployDir: 'target', isDiffUpdate: false }),
        /data integrity check/
    );
});

test('an intact unsigned full package passes integrity verification', async () => {
    const { pkg, verifyPackage } = load();
    await verifyPackage.call(pkg, { deployDir: 'target', isDiffUpdate: false });
});
