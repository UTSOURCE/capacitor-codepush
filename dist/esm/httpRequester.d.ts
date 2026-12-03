import { Configuration, Http } from "code-push/script/acquisition-sdk";
import type { Callback } from "./callbackUtil";
/**
 * XMLHttpRequest-based implementation of Http.Requester.
 */
export declare class HttpRequester implements Http.Requester {
    private contentType?;
    private receiptId?;
    private static readonly receiptServers;
    private static readonly updatePath;
    constructor(contentType?: string, receiptId?: string);
    static supportsDownloadReceipts(serverUrl: string): boolean;
    static sendDownloadReceipt(config: Configuration, deploymentKey: string, label: string, id: string): Promise<void>;
    request(verb: Http.Verb, url: string, callbackOrRequestBody: Callback<Http.Response> | string, callback?: Callback<Http.Response>): void;
    /**
     * Gets the HTTP method name as a string.
     * The reason for which this is needed is because the Http.Verb enum corresponds to integer values from native runtime.
     */
    private getHttpMethodName;
}
