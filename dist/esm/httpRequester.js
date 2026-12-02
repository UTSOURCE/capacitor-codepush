import { CapacitorHttp as NativeHttp } from "@capacitor/core";
/**
 * XMLHttpRequest-based implementation of Http.Requester.
 */
export class HttpRequester {
    constructor(contentType) {
        this.contentType = contentType;
    }
    request(verb, url, callbackOrRequestBody, callback) {
        var requestBody;
        var requestCallback = callback;
        // request(verb, url, callback)
        if (!requestCallback && typeof callbackOrRequestBody === "function") {
            requestCallback = callbackOrRequestBody;
        }
        // request(verb, url, requestBody, callback)
        if (typeof callbackOrRequestBody === "string") {
            requestBody = callbackOrRequestBody;
        }
        if (typeof requestBody === "string") {
            try {
                requestBody = JSON.parse(requestBody); // if it is stringify JSON string, parse
            }
            catch (e) {
                // do nothing
            }
        }
        var methodName = this.getHttpMethodName(verb);
        if (methodName === null) {
            requestCallback && requestCallback(new Error("Method Not Allowed"), null);
            return;
        }
        try {
            if (new URL(url).protocol !== "https:")
                throw new Error();
        }
        catch (_a) {
            requestCallback === null || requestCallback === void 0 ? void 0 : requestCallback(new Error("CodePush requires an HTTPS URL."), null);
            return;
        }
        const headers = {
            "X-CodePush-Plugin-Name": "cordova-plugin-code-push",
            "X-CodePush-Plugin-Version": "1.11.13",
            "X-CodePush-SDK-Version": "3.1.5"
        };
        if (this.contentType) {
            headers["Content-Type"] = this.contentType;
        }
        const options = {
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
        }
        else {
            options.data = requestBody;
        }
        NativeHttp.request(options)
            .then((nativeRes) => {
            if (typeof nativeRes.data === "object")
                nativeRes.data = JSON.stringify(nativeRes.data);
            var response = { statusCode: nativeRes.status, body: nativeRes.data };
            requestCallback && requestCallback(null, response);
        })
            .catch((err) => {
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
    getHttpMethodName(verb) {
        switch (verb) {
            case 0 /* Http.Verb.GET */:
                return "GET";
            case 4 /* Http.Verb.DELETE */:
                return "DELETE";
            case 1 /* Http.Verb.HEAD */:
                return "HEAD";
            case 8 /* Http.Verb.PATCH */:
                return "PATCH";
            case 2 /* Http.Verb.POST */:
                return "POST";
            case 3 /* Http.Verb.PUT */:
                return "PUT";
            case 5 /* Http.Verb.TRACE */:
            case 6 /* Http.Verb.OPTIONS */:
            case 7 /* Http.Verb.CONNECT */:
            default:
                return null;
        }
    }
}
//# sourceMappingURL=httpRequester.js.map