#import "CodePushReportingManager.h"
#import "StatusReport.h"

#pragma GCC diagnostic ignored "-Wundeclared-selector"

@implementation CodePushReportingManager

static NSString *const QueueKey = @"CodePushReportQueueV2";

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

        [self saveFailedReport:statusReport];
        NSArray *arguments = @[@(statusReport.status), statusReport.label ?: NSNull.null,
                               statusReport.appVersion ?: NSNull.null, statusReport.deploymentKey,
                               lastVersionLabelOrAppVersionParameter ?: NSNull.null,
                               lastVersionDeploymentKeyParameter ?: NSNull.null];
        NSData *data = [NSJSONSerialization dataWithJSONObject:arguments options:0 error:NULL];
        NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        NSString *script = [NSString stringWithFormat:@"window.codePush && window.codePush.reportStatus(...%@.map(value => value ?? undefined))", json];
        if ([webView respondsToSelector:@selector(evaluateJavaScript:completionHandler:)]) {
            // The WKWebView requires JS evaluation to occur on the main
            // thread starting with iOS11, so ensure that we dispatch to it before executing.
            dispatch_async(dispatch_get_main_queue(), ^{
                [webView performSelector:@selector(evaluateJavaScript:completionHandler:) withObject:script withObject: NULL];
            });
        }
    }
}

+ (NSMutableArray *)queue {
    NSUserDefaults *prefs = NSUserDefaults.standardUserDefaults;
    NSMutableArray *queue = [[prefs arrayForKey:QueueKey] mutableCopy] ?: [NSMutableArray new];
    NSDictionary *legacy = [prefs dictionaryForKey:FailedStatusReportKey];
    if (legacy) {
        if (![queue containsObject:legacy]) [queue addObject:legacy];
        [prefs setObject:queue forKey:QueueKey];
        [prefs removeObjectForKey:FailedStatusReportKey];
    }
    return queue;
}

+ (void)flush:(UIView *)webView {
    NSArray *items;
    @synchronized(self) { items = [[self queue] copy]; }
    for (NSDictionary *item in items)
        [self reportStatus:[[StatusReport alloc] initWithDictionary:item] withWebView:webView];
}

+ (BOOL)hasFailedReport { return [self getFailedReport] != nil; }

+ (StatusReport *)getFailedReport {
    @synchronized(self) {
        NSDictionary *first = [self queue].firstObject;
        return first ? [[StatusReport alloc] initWithDictionary:first] : nil;
    }
}

+ (NSArray *)identity:(StatusReport *)report {
    return @[@(report.status), report.label ?: NSNull.null, report.appVersion ?: NSNull.null, report.deploymentKey ?: NSNull.null];
}

+ (void)saveFailedReport:(StatusReport *)report {
    if (!report.deploymentKey) return;
    @synchronized(self) {
        NSMutableArray *queue = [self queue];
        for (NSDictionary *item in queue)
            if ([[self identity:[[StatusReport alloc] initWithDictionary:item]] isEqual:[self identity:report]]) return;
        [queue addObject:report.toDictionary];
        [NSUserDefaults.standardUserDefaults setObject:queue forKey:QueueKey];
    }
}

+ (void)saveSuccessfulReport:(StatusReport *)report {
    @synchronized(self) {
        NSUserDefaults *prefs = NSUserDefaults.standardUserDefaults;
        if (report.deploymentKey && (report.status == STORE_VERSION || report.status == UPDATE_CONFIRMED))
            [prefs setObject:@{LastVersionPreferenceLabelOrAppVersionKey:report.label ?: report.appVersion ?: @"",
                               LastVersionPreferenceDeploymentKeyKey:report.deploymentKey} forKey:LastVersionPreference];
        NSMutableArray *queue = [self queue];
        for (NSDictionary *item in queue.copy)
            if ([[self identity:[[StatusReport alloc] initWithDictionary:item]] isEqual:[self identity:report]]) [queue removeObject:item];
        [prefs setObject:queue forKey:QueueKey];
    }
}


@end


