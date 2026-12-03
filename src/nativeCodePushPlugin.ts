// Type definitions for Apache Cordova CodePush plugin.
// Project: https://github.com/Microsoft/cordova-plugin-code-push
//
// Copyright (c) Microsoft Corporation
// All rights reserved.
// Licensed under the MIT license.

import { InstallOptions } from "./installOptions";
import { Capacitor, PluginListenerHandle, registerPlugin } from "@capacitor/core";


import { DownloadProgress } from "./package";


// Keep these values aligned with the Android and iOS deployment report formats.
export enum ReportStatus {
    STORE_VERSION = 0,
    UPDATE_CONFIRMED = 1,
    UPDATE_ROLLED_BACK = 2
}

interface StatusReport {
    status: number;
    label: string;
    appVersion: string;
    deploymentKey: string;
    lastVersionLabelOrAppVersion?: string;
    lastVersionDeploymentKey?: string;
}

interface PluginCallResponse<T> {
    value: T;
}

interface NativeDecodeSignatureOptions {
    publicKey: string;
    signature: string;
}

interface NativePathOptions {
    path: string;
}

interface NativeHashOptions {
    packageHash: string;
}

interface NativeInstallOptions extends InstallOptions {
    startLocation: string;
    packageMetadata?: string;
    downloadId?: string;
}

interface NativeUnzipOptions extends InstallOptions {
    zipFile: string;
    targetDirectory: string;
}

interface NativeStatusReportOptions {
    statusReport: StatusReport;
}

export interface NativeCodePushPlugin {
    getDeploymentKey(): Promise<PluginCallResponse<string>>;
    getServerURL(): Promise<PluginCallResponse<string>>;
    getPublicKey(): Promise<PluginCallResponse<string>>;
    decodeSignature(options: NativeDecodeSignatureOptions): Promise<PluginCallResponse<string>>;
    getBinaryHash(): Promise<PluginCallResponse<string>>;
    getDataEntryType(options: NativePathOptions): Promise<PluginCallResponse<string | null>>;
    getPackageHash(options: NativePathOptions): Promise<PluginCallResponse<string>>;
    notifyApplicationReady(options?: { navigation?: string }): Promise<void>;
    mergeDiff(options: { candidate: string; deletedFiles: string[] }): Promise<void>;
    isFirstRun(options: NativeHashOptions): Promise<PluginCallResponse<boolean>>;
    isPendingUpdate(): Promise<PluginCallResponse<boolean>>;
    isFailedUpdate(options: NativeHashOptions): Promise<PluginCallResponse<boolean>>;
    install(options: NativeInstallOptions): Promise<void>;
    reportFailed(options: NativeStatusReportOptions & { sendNow?: boolean }): Promise<void>;
    reportSucceeded(options: NativeStatusReportOptions): Promise<void>;
    restartApplication(): Promise<void>;
    preInstall(options: NativeInstallOptions): Promise<void>;
    getAppVersion(): Promise<PluginCallResponse<string>>;
    getNativeBuildTime(): Promise<PluginCallResponse<string>>;
    unzip(options: NativeUnzipOptions): Promise<void>;
    downloadUpdate(options: { id: string; url: string; progress: boolean }): Promise<PluginCallResponse<string>>;
    cancelDownload(options: { id: string; url?: string }): Promise<void>;

    addListener(eventName: "codePushStatus", listenerFunc: (info: any) => void): void;
    addListener(eventName: "codePushDownloadProgress", listenerFunc: (progress: DownloadProgress & { id: string }) => void): Promise<PluginListenerHandle>;
}

// Capacitor uses these native method headers to dispatch plugin proxy calls.
export function supportsNativeDiff(): boolean {
    const runtime = Capacitor as typeof Capacitor & {
        PluginHeaders?: readonly { name: string; methods: readonly { name: string }[] }[];
    };
    return runtime.PluginHeaders?.find(plugin => plugin.name === "CodePush")
        ?.methods.some(method => method.name === "mergeDiff") === true;
}

export const CodePush = /*#__PURE__*/ registerPlugin<NativeCodePushPlugin>("CodePush");
