#import "StatusReport.h"
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

@interface CodePushReportingManager : NSObject

+ (void)reportStatus:(StatusReport *)statusReport withWebView:(UIView *)webView;
+ (BOOL)hasFailedReport;
+ (void)flush:(UIView *)webView;
+ (StatusReport *)getFailedReport;

+ (void)saveFailedReport:(StatusReport *)statusReport;
+ (void)saveSuccessfulReport:(StatusReport *)statusReport;

@end
