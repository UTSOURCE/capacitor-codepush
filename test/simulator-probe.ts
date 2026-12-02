import { codePush } from "../src/codePush";
import { LocalPackage } from "../src/localPackage";
import { CodePush as native } from "../src/nativeCodePushPlugin";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { InstallMode } from "../src/installMode";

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

async function run() {
    let phase = "";
    try { phase = await read(state); } catch {}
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
        await native.mergeDiff({ candidate: version("a"), deletedFiles: ["public/obsolete.txt"] });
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
        await codePush.notifyApplicationReady();
        check(JSON.parse(await read("codepush/currentPackage.json")).codePushInstallMode === -1, "confirmation");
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
        await native.reportFailed({ statusReport: {status:2, label:"QA's fixture", appVersion:"1.0", deploymentKey:"fixture",
            lastVersionLabelOrAppVersion:"", lastVersionDeploymentKey:""} });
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
        let received = false;
        window["codePush"].reportStatus = async (status, label, appVersion, deploymentKey) => {
            if (label === "QA's fixture") {
                await native.reportSucceeded({statusReport:{status,label,appVersion,deploymentKey,
                    lastVersionLabelOrAppVersion:"",lastVersionDeploymentKey:""}});
                received = true;
            }
        };
        await codePush.notifyApplicationReady();
        for (let i=0; !received && i<25; i++) await new Promise(resolve => setTimeout(resolve, 50));
        check(received, "durable deployment receipt");
        await write(state, "PASS");
    }
}
setTimeout(() => run().catch(e => write(state, "FAIL " + String(e.message).replace(/https?:\/\/\S+|[a-f0-9]{32,}/gi,"[redacted]").slice(0,150))), 1500);
