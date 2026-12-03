const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AcquisitionManager, AcquisitionStatus } = require('../dist/esm/acquisition/acquisition-sdk.js');

const config = {
    serverUrl: 'https://example.invalid/tenant', deploymentKey: 'fixture +/&',
    appVersion: '1.0', clientUniqueId: 'fixture-client', ignoreAppVersion: false
};
const query = (manager, pkg) => new Promise((resolve, reject) => {
    manager.queryUpdateWithCurrentPackage(pkg, (error, result) => error ? reject(error) : resolve(result));
});
const deploy = (manager, pkg, status, previous, previousKey) => new Promise((resolve, reject) => {
    manager.reportStatusDeploy(pkg, status, previous, previousKey, error => error ? reject(error) : resolve());
});

test('queries full and differential updates and maps the wire response', async () => {
    let info;
    let params;
    const manager = new AcquisitionManager({ request(verb, url, done) {
        assert.equal(verb, 0);
        const endpoint = new URL(url);
        assert.equal(endpoint.pathname, '/tenant/v0.1/public/codepush/update_check');
        params = Object.fromEntries(endpoint.searchParams);
        done(null, { statusCode: 200, body: JSON.stringify({ update_info: info }) });
    } }, config);

    const base = { appVersion: '1.1' };
    assert.equal(await query(manager, base), null);
    assert.deepEqual(params, {
        deployment_key: config.deploymentKey, app_version: '1.1',
        is_companion: 'false', client_unique_id: config.clientUniqueId
    });
    info = { is_available: false };
    assert.equal(await query(manager, base), null);
    info = { update_app_version: true, target_binary_range: '2.x' };
    assert.deepEqual(await query(manager, base), { updateAppVersion: true, appVersion: '2.x' });
    info = {
        is_available: true, target_binary_range: '1.x', description: 'Update', label: 'v2',
        package_hash: 'next', package_size: 42, download_url: '/fixture', is_mandatory: true
    };
    assert.deepEqual(await query(manager, { ...base, label: 'v1', packageHash: 'previous' }), {
        deploymentKey: config.deploymentKey, appVersion: '1.x', description: 'Update', label: 'v2',
        packageHash: 'next', packageSize: 42, downloadUrl: '/fixture', isMandatory: true
    });
    assert.equal(params.package_hash, 'previous');
    assert.equal(params.label, 'v1');
});

test('reports store installs, successful deployments and rollbacks with their previous deployment', async () => {
    const reports = [];
    const manager = new AcquisitionManager({ request(verb, url, body, done) {
        assert.equal(verb, 2);
        assert.equal(new URL(url).pathname, '/tenant/v0.1/public/codepush/report_status/deploy');
        reports.push(JSON.parse(body));
        done(null, { statusCode: 204 });
    } }, config);
    const store = {
        deployment_key: config.deploymentKey, app_version: config.appVersion, client_unique_id: config.clientUniqueId
    };
    await deploy(manager);
    assert.deepEqual(reports[0], store);
    const pkg = { appVersion: '1.1', label: 'v2' };
    for (const status of [AcquisitionStatus.DeploymentSucceeded, AcquisitionStatus.DeploymentFailed]) {
        await deploy(manager, pkg, status, 'v1', 'previous');
        assert.deepEqual(reports.at(-1), {
            ...store, app_version: pkg.appVersion, label: pkg.label, status,
            previous_label_or_app_version: 'v1', previous_deployment_key: 'previous'
        });
    }
    await assert.rejects(deploy(manager, pkg, 'invalid'));
    assert.equal(reports.length, 3);
});

test('update errors omit the request URL and response contents and allow a later retry', async () => {
    let response;
    const manager = new AcquisitionManager({ request(_verb, _url, done) { done(null, response); } }, config);
    for (const statusCode of [0, 404, 503, 200]) {
        response = { statusCode, body: 'sensitive fixture contents' };
        await assert.rejects(query(manager, { appVersion: '1' }), error => {
            assert.doesNotMatch(error.message, /fixture|deployment_key|client_unique_id|example\.invalid/);
            return true;
        });
    }
    response = { statusCode: 200, body: '{}' };
    assert.equal(await query(manager, { appVersion: '1' }), null);
});
