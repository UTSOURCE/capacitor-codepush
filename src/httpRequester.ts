import { Configuration, Http } from "code-push/script/acquisition-sdk";
import type { Callback } from "./callbackUtil";
import type { HttpResponse, HttpOptions } from "@capacitor/core";
import { CapacitorHttp as NativeHttp } from "@capacitor/core";


/**
 * XMLHttpRequest-based implementation of Http.Requester.
 */
export class HttpRequester implements Http.Requester {
    private static readonly receiptServers = new Set<string>();
    private static readonly updatePath = "/v0.1/public/codepush/update_check";

    constructor(private contentType?: string, private receiptId?: string) {}

    public static supportsDownloadReceipts(serverUrl: string): boolean {
        return HttpRequester.receiptServers.has(serverUrl.replace(/\/+$/, ""));
    }

    public static sendDownloadReceipt(config: Configuration, deploymentKey: string, label: string, id: string): Promise<void> {
        const requester = new HttpRequester("application/json", id);
        const url = config.serverUrl.replace(/\/+$/, "") + "/v0.1/public/codepush/report_status/download";
        const body = { deployment_key: deploymentKey, client_unique_id: config.clientUniqueId, label };
        return new Promise((resolve, reject) => {
            requester.request(Http.Verb.POST, url, JSON.stringify(body), (error, response) => {
                if (error) reject(error);
                else if (response.statusCode === 200 && response.body === "OK") resolve();
                else reject(new Error("Download receipt was not acknowledged."));
            });
        });
    }

    public request(verb: Http.Verb, url: string, callbackOrRequestBody: Callback<Http.Response> | string, callback?: Callback<Http.Response>): void {
        var requestBody: any;
        var requestCallback: Callback<Http.Response> = callback!;

        // request(verb, url, callback)
        if (!requestCallback && typeof callbackOrRequestBody === "function") {
            requestCallback = <Callback<Http.Response>>callbackOrRequestBody;
        }

        // request(verb, url, requestBody, callback)
        if (typeof callbackOrRequestBody === "string") {
            requestBody = <string>callbackOrRequestBody;
        }

        if (typeof requestBody === "string") {
            try {
                requestBody = JSON.parse(requestBody); // if it is stringify JSON string, parse
            } catch (e) {
                // do nothing
            }
        }

        var methodName = this.getHttpMethodName(verb);
        if (methodName === null) {
            requestCallback && requestCallback(new Error("Method Not Allowed"), null);
            return;
        }

        try {
            if (new URL(url).protocol !== "https:") throw new Error();
        } catch {
            requestCallback?.(new Error("CodePush requires an HTTPS URL."), null);
            return;
        }
        const headers: { [key: string]: string } = {
            "X-CodePush-Plugin-Name": "cordova-plugin-code-push",
            "X-CodePush-Plugin-Version": "1.11.13",
            "X-CodePush-SDK-Version": "3.1.5"
        };
        if (this.receiptId) headers["X-CodePush-Receipt-Id"] = this.receiptId;
        if (this.contentType) {
            headers["Content-Type"] = this.contentType;
        }
        const options: HttpOptions = {
            method: methodName,
            url,
            disableRedirects: true,
            headers,
            // Without explicit timeouts a stalled connection never settles the
            // promise below, which would leave the whole sync hanging forever.
            connectTimeout: 15000,
            readTimeout: 60000
        };
        if (methodName === "GET") {
            options.params = requestBody;
        } else {
            options.data = requestBody;
        }
        NativeHttp.request(options)
            .then((nativeRes: HttpResponse) => {
                if (methodName === "GET" && nativeRes.status === 200) {
                    const endpoint = new URL(url);
                    if (endpoint.pathname.endsWith(HttpRequester.updatePath)) {
                        const server = endpoint.origin + endpoint.pathname.slice(0, -HttpRequester.updatePath.length);
                        const supported = Object.entries(nativeRes.headers || {}).some(([name, value]) =>
                            name.toLowerCase() === "x-codepush-download-receipts" && value === "1");
                        if (supported) HttpRequester.receiptServers.add(server);
                        else HttpRequester.receiptServers.delete(server);
                    }
                }
                if (typeof nativeRes.data === "object") nativeRes.data = JSON.stringify(nativeRes.data);
                var response: Http.Response = { statusCode: nativeRes.status, body: nativeRes.data };
                requestCallback && requestCallback(null, response);
            })
            .catch((err: any) => {
                // Previously missing: a rejected request (offline, DNS failure,
                // timeout) left requestCallback uncalled, so the caller's promise
                // never settled and CodePush.SyncInProgress stayed true forever,
                // silently disabling all later syncs until the app restarted.
                requestCallback && requestCallback(err instanceof Error ? err : new Error(String(err)), null);
            });
    }

    /**
     * Gets the HTTP method name as a string.
     * The reason for which this is needed is because the Http.Verb enum corresponds to integer values from native runtime.
     */
    private getHttpMethodName(verb: Http.Verb): string | null {
        switch (verb) {
            case Http.Verb.GET:
                return "GET";
            case Http.Verb.DELETE:
                return "DELETE";
            case Http.Verb.HEAD:
                return "HEAD";
            case Http.Verb.PATCH:
                return "PATCH";
            case Http.Verb.POST:
                return "POST";
            case Http.Verb.PUT:
                return "PUT";
            case Http.Verb.TRACE:
            case Http.Verb.OPTIONS:
            case Http.Verb.CONNECT:
            default:
                return null;
        }
    }
}
