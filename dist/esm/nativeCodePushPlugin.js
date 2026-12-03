// Type definitions for Apache Cordova CodePush plugin.
// Project: https://github.com/Microsoft/cordova-plugin-code-push
//
// Copyright (c) Microsoft Corporation
// All rights reserved.
// Licensed under the MIT license.
import { Capacitor, registerPlugin } from "@capacitor/core";
// Keep these values aligned with the Android and iOS deployment report formats.
export var ReportStatus;
(function (ReportStatus) {
    ReportStatus[ReportStatus["STORE_VERSION"] = 0] = "STORE_VERSION";
    ReportStatus[ReportStatus["UPDATE_CONFIRMED"] = 1] = "UPDATE_CONFIRMED";
    ReportStatus[ReportStatus["UPDATE_ROLLED_BACK"] = 2] = "UPDATE_ROLLED_BACK";
})(ReportStatus || (ReportStatus = {}));
// Capacitor uses these native method headers to dispatch plugin proxy calls.
export function supportsNativeDiff() {
    var _a, _b;
    const runtime = Capacitor;
    return ((_b = (_a = runtime.PluginHeaders) === null || _a === void 0 ? void 0 : _a.find(plugin => plugin.name === "CodePush")) === null || _b === void 0 ? void 0 : _b.methods.some(method => method.name === "mergeDiff")) === true;
}
export const CodePush = /*#__PURE__*/ registerPlugin("CodePush");
//# sourceMappingURL=nativeCodePushPlugin.js.map