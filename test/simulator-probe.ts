import { codePush } from "../src/codePush";
import { LocalPackage } from "../src/localPackage";
import { CodePush as native } from "../src/nativeCodePushPlugin";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { InstallMode } from "../src/installMode";
import { Sdk } from "../src/sdk";
import { supportsNativeDiff } from "../src/nativeCodePushPlugin";
import { AcquisitionManager } from "../src/acquisition/acquisition-sdk";

const dir = Directory.Data;
const state = "simulator-state";
const write = (path: string, data: string) => Filesystem.writeFile({ directory: dir, path, data, recursive: true, encoding: Encoding.UTF8 });
const read = async (path: string) => (await Filesystem.readFile({ directory: dir, path, encoding: Encoding.UTF8 })).data as string;
const check = (ok: boolean, reason: string) => { if (!ok) throw Error(reason); };
const version = (id: string) => "codepush/deploy/versions/" + id.repeat(32);
async function mustReject(operation: Promise<unknown>, reason: string) {
    try { await operation; } catch { return; }
    throw Error(reason);
}

async function legacyNative(phase: string) {
    check(!supportsNativeDiff(), "legacy native unexpectedly supports diff");
    const hash = phase ? JSON.parse(await read("codepush/currentPackage.json")).packageHash :
        (await (await fetch("full-info.json")).json()).hash;
    // Keep the real acquisition SDK and substitute only its HTTP transport.
    const manager = new AcquisitionManager({request(_verb, url, done) {
        if (new URL(url).searchParams.has("package_hash")) throw Error("diff requested on legacy native");
        done(null,{statusCode:200,body:JSON.stringify({update_info:{is_available:true,package_hash:hash,
            label:"fixture",target_binary_range:"1",download_url:"https://example.invalid/full"}})});
    }} as any, {deploymentKey:"fixture",serverUrl:"https://example.invalid/", appVersion:"1"} as any);
    Sdk.getAcquisitionManager = async () => manager;
    const available = await new Promise<any>((ok,fail) => codePush.checkForUpdate(ok,fail,"fixture"));
    if (phase === "LEGACY-INSTALL") {
        check(!available, "matching full update repeated");
        await codePush.notifyApplicationReady();
        check(JSON.parse(await read("codepush/currentPackage.json")).codePushInstallMode === -1, "legacy native confirmation");
        await write(state, "PASS");
        return;
    }
    check(available?.packageHash === hash, "legacy full package query");
    const bytes = new Uint8Array(await (await fetch("full.bin")).arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const file = await Filesystem.writeFile({directory:Directory.Cache,path:"full.zip",data:btoa(binary)});
    const pkg = new LocalPackage();
    pkg.packageHash = hash;
    pkg.localPath = file.uri;
    pkg.label = "fixture";
    await write(state,"LEGACY-INSTALL");
    await pkg.install({installMode: InstallMode.IMMEDIATE});
}

const failureLabel = "QA's fixture";
function captureFailureReports(online: boolean) {
    let attempts = 0;
    const manager = new AcquisitionManager({request(_verb, _url, body, done) {
        const data = JSON.parse(body);
        if (data.label === failureLabel) {
            check(data.status === "DeploymentFailed", "wrong failure status");
            attempts++;
        }
        if (online) done(null, { statusCode: 200, body: "" });
        else done(new Error("fixture offline"), null);
    }} as any, {deploymentKey: "fixture", serverUrl: "https://example.invalid", appVersion: "1.0"} as any);
    Sdk.getAcquisitionManager = async () => manager;
    return () => attempts;
}
async function waitForReport(count: () => number) {
    for (let i = 0; i < 40 && count() === 0; i++) await new Promise(resolve => setTimeout(resolve, 50));
    check(count() === 1, "deployment failure report count");
}

async function run() {
    let phase = "";
    try { phase = await read(state); } catch {}
    if (document.documentElement.dataset.legacyNative) return legacyNative(phase);
    const page = document.documentElement.dataset.page || "base";
    const delta = "codepush/download/unzipped/public/";
    if (!phase && page === "base") {
        await write(state, "START");
        await mustReject(native.downloadUpdate({ id: "c".repeat(32), url: "http://localhost/", progress: false }), "http accepted");
        const signature = await (await fetch("signature.json")).json();
        check((await native.decodeSignature(signature)).value === "fixture", "RS256 validation");
        await mustReject(native.decodeSignature({ ...signature, publicKey: signature.otherKey }), "incorrect signing key accepted");
        await write(delta + "sample.txt", "added");
        await Filesystem.mkdir({ directory: dir, path: "codepush/deploy/versions", recursive: true });
        await mustReject(native.mergeDiff({ candidate: version("e"), deletedFiles: [17 as any] }), "invalid list accepted");
        await write(delta + "help/index.html", "new child");
        await write(delta + "news", "new file");
        await native.mergeDiff({ candidate: version("a"), deletedFiles: ["public/obsolete.txt", "public/help", "public/news/old.txt"] });
        check(await read(version("a") + "/public/help/index.html") === "new child", "file to directory");
        check(await read(version("a") + "/public/news") === "new file", "directory to file");
        check((await read(version("a") + "/public/index.html")).includes("simulator-probe"), "binary baseline");
        check(await read(version("a") + "/public/sample.txt") === "added", "diff overlay");
        await mustReject(read(version("a") + "/public/obsolete.txt"), "diff deletion");
        const baseline = await native.getBinaryHash();
        await Filesystem.rmdir({ directory: dir, path: "codepush/download", recursive: true });
        await native.mergeDiff({ candidate: version("d"), deletedFiles: [] });
        check(baseline.value === (await native.getPackageHash({ path: version("d") })).value, "binary hash mismatch");
        const fixture = await (await fetch("delta.bin")).blob();
        const bytes = new Uint8Array(await fixture.arrayBuffer());
        const {uri} = await Filesystem.writeFile({ directory: Directory.Cache, path: "probe.zip", data: btoa(String.fromCharCode(...bytes)) });
        const pkg = new LocalPackage();
        pkg.localPath = uri;
        pkg.packageHash = (await native.getPackageHash({path: version("a")})).value;
        pkg.label = "fixture";
        // The archive applies the same overlay/deletion as the independently prepared reference.
        await write(state, "INSTALL");
        await pkg.install({ installMode: InstallMode.IMMEDIATE });
        return;
    }
    if (phase === "INSTALL") {
        const token = new URL(location.href).searchParams.get("codePushNavigation");
        if (!token) return;
        const meta = JSON.parse(await read("codepush/currentPackage.json"));
        check(await read(meta.localPath + "/public/sample.txt") === "added", "installed diff");
        await mustReject(native.notifyApplicationReady({ navigation: "previous-document" }), "stale document confirmed");
        // The actual 9.0.5 wrapper calls native notifyApplicationReady() with no arguments.
        const legacy = document.createElement("script");
        legacy.src = "legacy-ready.js";
        await new Promise<void>((resolve,reject) => { legacy.onload = () => resolve(); legacy.onerror = reject; document.head.appendChild(legacy); });
        try { await window["codePush"].notifyApplicationReady(); } finally { window["codePush"] = codePush; }
        check(JSON.parse(await read("codepush/currentPackage.json")).codePushInstallMode === -1, "legacy JS confirmation");
        await write(delta + "index.html", document.documentElement.outerHTML.replace('<html', '<html data-page="candidate"'));
        await native.mergeDiff({candidate: version("b"), deletedFiles: []});
        await native.install({ startLocation: version("b"), installMode: 1, minimumBackgroundDuration: 0,
          packageMetadata: JSON.stringify({...meta, localPath: version("b"), label:"second"}) });
        await write(state, "PENDING");
        return;
    }
    if (phase === "PENDING" && page === "candidate") {
        check(JSON.parse(await read("codepush/currentPackage.json")).codePushInstallMode === 0, "deferred activation");
        await write(state, "UNCONFIRMED");
        return;
    }
    if (phase === "UNCONFIRMED" && page !== "candidate") {
        const meta = JSON.parse(await read("codepush/currentPackage.json"));
        check(meta.label === "fixture" && meta.codePushInstallMode === -1, "stable rollback");
        await write(delta + "index.html", "<html>pending</html>");
        await native.mergeDiff({candidate: version("c"), deletedFiles: []});
        await native.install({ startLocation: version("c"), installMode: 1, minimumBackgroundDuration: 0,
          packageMetadata: JSON.stringify({...meta, localPath:version("c"),label:"missing"}) });
        await Filesystem.deleteFile({ directory:dir, path:version("c")+"/public/index.html" });
        const count = captureFailureReports(false);
        const invalid = new LocalPackage();
        invalid.localPath = (await Filesystem.getUri({directory: Directory.Cache, path: "missing.zip"})).uri;
        invalid.label = failureLabel;
        invalid.appVersion = "1.0";
        invalid.deploymentKey = "fixture";
        await mustReject(invalid.install({installMode: InstallMode.IMMEDIATE}), "missing archive accepted");
        await waitForReport(count);
        await write(state, "MISSING");
        return;
    }
    if (phase === "MISSING") {
        const current = await native.getDataEntryType({path:"codepush/currentPackage.json"});
        check(current.value === "file", "stable manifest lost");
        if (current.value) {
            const meta = JSON.parse(await read("codepush/currentPackage.json"));
            check(meta.label === "fixture" && meta.codePushInstallMode === -1, "missing entry confirmed");
        }
        check(!(await native.getDataEntryType({path:version("d")})).value, "orphan retained");
        const count = captureFailureReports(true);
        // Wait for the bridge ACK as well as the fixture's HTTP response before terminating.
        const send = codePush.reportStatus.bind(codePush);
        let settled = false;
        codePush.reportStatus = async (...args) => {
            await send(...args);
            if (args[1] === failureLabel) settled = true;
        };
        await codePush.notifyApplicationReady();
        await waitForReport(count);
        for (let i = 0; !settled && i < 40; i++) await new Promise(resolve => setTimeout(resolve, 50));
        check(settled, "deployment report ACK");
        await write(state, "ACKED");
        return;
    }
    if (phase === "ACKED") {
        const count = captureFailureReports(true);
        await codePush.notifyApplicationReady();
        await new Promise(resolve => setTimeout(resolve, 500));
        check(count() === 0, "acknowledged receipt replayed");
        await write(state, "PASS");
    }
}
setTimeout(() => run().catch(e => write(state, "FAIL " + String(e.message).replace(/https?:\/\/\S+|[a-f0-9]{32,}/gi,"[redacted]").slice(0,150))), 1500);
