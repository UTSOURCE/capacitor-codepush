#import "CodePushReportingManager.h"
#import "StatusReport.h"

#pragma GCC diagnostic ignored "-Wundeclared-selector"

@implementation CodePushReportingManager

int HasFailedReport = -1; // -1 = unset, 0 = false, 1 = true

NSString* const FailedStatusReportKey = @"CODE_PUSH_FAILED_STATUS_REPORT_KEY";
NSString* const LastVersionPreference = @"CODE_PUSH_LAST_VERSION";
NSString* const LastVersionPreferenceDeploymentKeyKey = @"LAST_VERSION_DEPLOYMENT_KEY_KEY";
NSString* const LastVersionPreferenceLabelOrAppVersionKey = @"LAST_VERSION_LABEL_OR_APP_VERSION_KEY";

+ (void)reportStatus:(StatusReport*)statusReport withWebView:(UIView*)webView {
    @synchronized(self) {
        if (!statusReport.deploymentKey) {
            return;
        }

        NSString* lastVersionLabelOrAppVersionParameter = statusReport.lastVersionLabelOrAppVersion;
        NSString* lastVersionDeploymentKeyParameter = statusReport.lastVersionDeploymentKey;
        if (!lastVersionLabelOrAppVersionParameter && !lastVersionDeploymentKeyParameter) {
            NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
            NSDictionary* lastVersion = [preferences objectForKey:LastVersionPreference];
            if (lastVersion) {
                lastVersionLabelOrAppVersionParameter = lastVersion[LastVersionPreferenceLabelOrAppVersionKey];
                lastVersionDeploymentKeyParameter = lastVersion[LastVersionPreferenceDeploymentKeyKey];
            }
        }

        /* JS function to call: window.codePush.reportStatus(status: number, label: String, appVersion: String, deploymentKey: String) */
        NSArray *arguments = @[@(statusReport.status), statusReport.label ?: NSNull.null,
                               statusReport.appVersion ?: NSNull.null, statusReport.deploymentKey,
                               lastVersionLabelOrAppVersionParameter ?: NSNull.null,
                               lastVersionDeploymentKeyParameter ?: NSNull.null];
        NSData *data = [NSJSONSerialization dataWithJSONObject:arguments options:0 error:NULL];
        NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        NSString *script = [NSString stringWithFormat:@"document.addEventListener(\"deviceready\", function () { window.codePush.reportStatus(...%@.map(value => value ?? undefined)); });", json];
        if ([webView respondsToSelector:@selector(evaluateJavaScript:completionHandler:)]) {
            // The WKWebView requires JS evaluation to occur on the main
            // thread starting with iOS11, so ensure that we dispatch to it before executing.
            dispatch_async(dispatch_get_main_queue(), ^{
                [webView performSelector:@selector(evaluateJavaScript:completionHandler:) withObject:script withObject: NULL];
            });
        }
    }
}

+ (BOOL)hasFailedReport {
    if (HasFailedReport == -1) {
        HasFailedReport = [self getFailedReport] != nil;
    }

    return HasFailedReport;
}

+ (StatusReport*)getFailedReport {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    NSDictionary* failedReportDict = [preferences objectForKey:FailedStatusReportKey];
    if (!failedReportDict) {
        return nil;
    }

    return [[StatusReport alloc] initWithDictionary:failedReportDict];
}

+ (StatusReport*)getAndClearFailedReport {
    StatusReport* failedReport = [self getFailedReport];
    [self clearFailedReport];
    HasFailedReport = 0;
    return failedReport;
}

+ (void)clearFailedReport {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    [preferences removeObjectForKey:FailedStatusReportKey];
    [preferences synchronize];
}

+ (void)saveFailedReport:(StatusReport*)statusReport {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    [preferences setObject:[statusReport toDictionary] forKey:FailedStatusReportKey];
    [preferences synchronize];
    HasFailedReport = 1;
}

+ (void)saveSuccessfulReport:(StatusReport*)statusReport {
    if (statusReport.status == STORE_VERSION || statusReport.status == UPDATE_CONFIRMED) {
        NSDictionary* newLastVersion = @{
                                         LastVersionPreferenceLabelOrAppVersionKey:(statusReport.label ? statusReport.label : statusReport.appVersion),
                                         LastVersionPreferenceDeploymentKeyKey:statusReport.deploymentKey
                                        };
        NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
        [preferences setObject:newLastVersion forKey:LastVersionPreference];
        [preferences synchronize];
        [self clearFailedReport];
        HasFailedReport = 0;
    }
}

@end


