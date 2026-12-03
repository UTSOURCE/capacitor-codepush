#if __has_include(<Capacitor/Capacitor-Swift.h>)
#import <Capacitor/Capacitor-Swift.h>
#endif
#import "CodePush.h"
#import "CodePushJWT.h"
#import "CodePushPackageManager.h"
#import "CodePushPackageMetadata.h"
#import "CodePushReportingManager.h"
#import "InstallMode.h"
#import "InstallOptions.h"
#import "StatusReport.h"
#import "UpdateHashUtils.h"
#import "Utilities.h"
#import <CommonCrypto/CommonDigest.h>
#import <Capacitor/Capacitor.h>
#if __has_include("CodePushZipFoundation-Swift.h")
#import "CodePushZipFoundation-Swift.h"
#elif __has_include(<CodePushZipFoundation/CodePushZipFoundation-Swift.h>)
#import <CodePushZipFoundation/CodePushZipFoundation-Swift.h>
#elif __has_feature(modules)
@import CodePushZipFoundation;
#elif __has_include("CapCodepush-Swift.h")
#import "CapCodepush-Swift.h"
#elif __has_include(<CapCodepush/CapCodepush-Swift.h>)
#import <CapCodepush/CapCodepush-Swift.h>
#else
#error "Unable to import generated Swift header for ZipHelper."
#endif

@interface CodePushDownload : NSObject
@property(nonatomic, strong) CAPPluginCall *call;
@property(nonatomic, strong) NSURL *archive;
@property(nonatomic, strong) NSURL *resumeFile;
@property(nonatomic) BOOL resumed;
@property(nonatomic) BOOL cancelled;
@property(nonatomic, strong) NSURLSessionDownloadTask *task;
@property(nonatomic, strong) NSError *writeError;
@property(nonatomic, assign) BOOL progress;
@property(nonatomic, assign) NSTimeInterval lastProgress;
@end

@implementation CodePushDownload
@end

@interface CodePushPlugin () <UIScrollViewDelegate, NSURLSessionDownloadDelegate>

@property(readwrite, assign, nonatomic) NSString *getServerURL;
@property(readwrite, assign, nonatomic) NSString *getDeploymentKey;
@property(readwrite, assign, nonatomic) NSString *getNativeBuildTime;
@property(readwrite, assign, nonatomic) NSString *getAppVersion;
@property(readwrite, assign, nonatomic) BOOL install;
@property(readwrite, assign, nonatomic) BOOL preInstall;
@property(readwrite, assign, nonatomic) BOOL isFailedUpdate;
@property(readwrite, assign, nonatomic) BOOL isFirstRun;
@property(readwrite, assign, nonatomic) BOOL isPendingUpdate;
@property(readwrite, assign, nonatomic) BOOL restartApplication;
@property(readwrite, assign, nonatomic) NSString *getBinaryHash;
@property(readwrite, assign, nonatomic) NSString *getPackageHash;
@property(nonatomic, readwrite) NSString *decodeSignature;
@property(readwrite, assign, nonatomic) NSString *getPublicKey;
@property(nonatomic, strong) NSURLSession *downloadSession;
@property(nonatomic, strong) NSMutableDictionary<NSString *, CodePushDownload *> *downloads;
@property(nonatomic) BOOL activationFailed;
@property(atomic, copy) NSString *navigation;

- (void)setServerBasePath:(NSString *)serverPath;
- (NSURL *)downloadArchive:(NSString *)identifier;
- (BOOL)activatePending;

@end

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wprotocol"
// suppressing warnings of the type: "Class 'CodePushPlugin' does not conform to
// protocol 'CAPBridgedPlugin'" protocol conformance for this class is
// implemented by a macro and clang isn't detecting that
@implementation CodePushPlugin

static NSString *specifiedServerPath = @"";
bool didUpdate = false;
bool pendingInstall = false;
NSDate *lastResignedDate;
NSString *const DeploymentKeyPreference = @"IOS_DEPLOY_KEY";
NSString *const PublicKeyPreference = @"IOS_PUBLIC_KEY";
StatusReport *rollbackStatusReport = nil;

- (void)getBinaryHash:(CAPPluginCall *)call {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    NSString *stamp = [Utilities getApplicationTimestamp];
    NSString *build = [NSString stringWithFormat:@"%@/%@/%@", [Utilities getApplicationVersion],
                       [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"], stamp];
    NSUserDefaults *prefs = NSUserDefaults.standardUserDefaults;
    NSDictionary *cache = [prefs dictionaryForKey:@"CodePushBinaryHashV2"];
    NSString *hash = stamp && [cache[@"build"] isEqual:build] ? cache[@"hash"] : nil;
    NSError *error = nil;
    if (!hash) {
      hash = [UpdateHashUtils getBinaryHash:&error];
      if (hash && !error && stamp) [prefs setObject:@{@"build": build, @"hash": hash} forKey:@"CodePushBinaryHashV2"];
    }
    if (error || !hash) [call reject:@"Could not compute the binary hash." :nil :error :@{}];
    else [call resolve:@{@"value": hash}];
  });
}


- (void)getPackageHash:(CAPPluginCall *)call {
  NSString *path = [self getString:call field:@"path" defaultValue:nil];
  if (!path) {
    [call reject:@"No path supplied":nil:nil:@{}];
  } else {
    path = [[NSSearchPathForDirectoriesInDomains(NSDocumentDirectory,
                                                 NSUserDomainMask, YES)[0]
        stringByAppendingPathComponent:path]
        stringByAppendingPathComponent:@"public"];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      NSError *error = nil;
      NSString *hash = [UpdateHashUtils getHashForPath:path error:&error];
      if (error || !hash) [call reject:@"Could not compute the update hash." :nil :error :@{}];
      else [call resolve:@{@"value": hash}];
    });
  }
}


- (void)getPublicKey:(CAPPluginCall *)call {
  NSString *publicKey = [[self getConfig] getString:PublicKeyPreference :nil];
  if (!publicKey) {
    [call resolve:nil]; /* Returning @{@"value":nil} causes an uncaught
                           exception */
  } else {
    [call resolve:@{@"value" : publicKey}];
  }
}

- (void)decodeSignature:(CAPPluginCall *)call {
  NSString *publicKey = [self getString:call
                                  field:@"publicKey"
                           defaultValue:nil];

  // remove BEGIN / END tags and line breaks from public key string
  publicKey = [publicKey
      stringByReplacingOccurrencesOfString:@"-----BEGIN PUBLIC KEY-----\n"
                                withString:@""];
  publicKey = [publicKey
      stringByReplacingOccurrencesOfString:@"-----END PUBLIC KEY-----"
                                withString:@""];
  publicKey = [publicKey stringByReplacingOccurrencesOfString:@"\n"
                                                   withString:@""];

  NSString *jwt = [self getString:call field:@"signature" defaultValue:nil];

  id<JWTAlgorithmDataHolderProtocol> verifyDataHolder =
      [JWTAlgorithmRSFamilyDataHolder new]
          .keyExtractorType([JWTCryptoKeyExtractor publicKeyWithPEMBase64].type)
          .algorithmName(@"RS256")
          .secret(publicKey);
  JWTCodingBuilder *verifyBuilder =
      [JWTDecodingBuilder decodeMessage:jwt].addHolder(verifyDataHolder);
  JWTCodingResultType *verifyResult = verifyBuilder.result;
  if (verifyResult.successResult) {
    NSLog(@"JWT signature verified.");
    [call resolve:@{
      @"value" : verifyResult.successResult.payload[@"contentHash"]
    }];
  } else {
    [call reject:[@"Signature verification failed: "
                     stringByAppendingString:verifyResult.errorResult.error
                                                 .description
    ]:nil:nil:@{}];
  }
}

- (BOOL)handleUnconfirmedInstall {
  if ([CodePushPackageManager installNeedsConfirmation]) {
    /* save reporting status */
    CodePushPackageMetadata *currentMetadata =
        [CodePushPackageManager getCurrentPackageMetadata];
    if (![CodePushPackageManager revertToPreviousVersion:nil]) return NO;
    if (currentMetadata) rollbackStatusReport =
        [[StatusReport alloc] initWithStatus:UPDATE_ROLLED_BACK
                                    andLabel:currentMetadata.label
                               andAppVersion:currentMetadata.appVersion
                            andDeploymentKey:currentMetadata.deploymentKey];
    if (currentMetadata) [CodePushReportingManager saveFailedReport:rollbackStatusReport];
  }
  return YES;
}

- (void)notifyApplicationReady:(CAPPluginCall *)call {
  BOOL awaitingConfirmation = [CodePushPackageManager installNeedsConfirmation];
  NSError *error;
  if (awaitingConfirmation && (!self.navigation || ![self.navigation isEqualToString:call.options[@"navigation"]])) {
    [call reject:@"The running document does not own this update." :nil :nil :@{}];
    return;
  }
  if (self.activationFailed || (awaitingConfirmation && ![CodePushPackageManager transitionToConfirmed:YES error:&error])) {
    [call reject:@"Could not confirm the update." :nil :error :@{}];
    return;
  }
  if ([CodePushPackageManager isBinaryFirstRun]) {
    // Report first run of a binary version app
    [CodePushPackageManager markBinaryFirstRunFlag];
    NSString *appVersion = [Utilities getApplicationVersion];
    NSString *deploymentKey = [[self getConfig] getString:DeploymentKeyPreference :nil];
    StatusReport *statusReport =
        [[StatusReport alloc] initWithStatus:STORE_VERSION
                                    andLabel:nil
                               andAppVersion:appVersion
                            andDeploymentKey:deploymentKey];
    [CodePushReportingManager saveFailedReport:statusReport];
  } else if (awaitingConfirmation) {
    // Report CodePush update installation that has not been confirmed yet
    CodePushPackageMetadata *currentMetadata =
        [CodePushPackageManager getCurrentPackageMetadata];
    StatusReport *statusReport =
        [[StatusReport alloc] initWithStatus:UPDATE_CONFIRMED
                                    andLabel:currentMetadata.label
                               andAppVersion:currentMetadata.appVersion
                            andDeploymentKey:currentMetadata.deploymentKey];
    [CodePushReportingManager saveFailedReport:statusReport];
  } else if (rollbackStatusReport) {
    [CodePushReportingManager saveFailedReport:rollbackStatusReport];
    rollbackStatusReport = nil;
  }
  [CodePushReportingManager flush:self.webView];


  // Mark the update as confirmed and not requiring a rollback
  if (awaitingConfirmation) {
    [CodePushPackageManager cleanOldPackage];
  }
  [call resolve];
}

- (NSNumber *)getNumber:(CAPPluginCall *)call
                  field:(NSString *)field
           defaultValue:(NSNumber *)defaultValue {
  id idVal = [call.options objectForKey:field];
  if (![idVal isKindOfClass:[NSNumber class]]) {
    return defaultValue;
  }
  NSNumber *value = (NSNumber *)idVal;
  if (value == nil) {
    return defaultValue;
  }
  return value;
}

- (void)install:(CAPPluginCall *)call {
  NSString *location = [self getString:call
                                 field:@"startLocation"
                          defaultValue:nil];
  NSNumber *installMode = [self getNumber:call
                                    field:@"installMode"
                             defaultValue:IMMEDIATE];
  NSNumber *minimumBackgroundDuration =
      [self getNumber:call field:@"minimumBackgroundDuration" defaultValue:0];

  InstallOptions *options = [[InstallOptions alloc] init];
  [options setInstallMode:[installMode intValue]];
  [options setMinimumBackgroundDuration:[minimumBackgroundDuration intValue]];

  BOOL immediate = options.installMode == IMMEDIATE;
  NSURL *startPage = location ? [self getStartPageURLForLocalPackage:location] : nil;
  if (!startPage || (immediate && ![self.bridge.viewController isKindOfClass:[CAPBridgeViewController class]])) {
    [call reject:@"Could not find the package start page or WebView." :nil :nil :@{}];
    return;
  }

  NSString *metadata = [call.options objectForKey:@"packageMetadata"];
  if (metadata) {
    if ([CodePushPackageManager installNeedsConfirmation]) {
      [call reject:@"The running update must be confirmed before installing another update." :nil :nil :@{}];
      return;
    }
    NSError *error;
    if (![CodePushPackageManager installManifest:metadata options:options error:&error]) {
      [call reject:@"Could not write update metadata." :nil :error :@{}];
      return;
    }
    didUpdate = immediate;
  } else if (immediate) {
    [CodePushPackageManager clearPendingInstall];
    [self markUpdate];
  } else {
    /* install on restart or on resume */
    [CodePushPackageManager savePendingInstall:options];
  }

  NSURL *archive = [self downloadArchive:[call.options objectForKey:@"downloadId"]];
  if (archive) [[NSFileManager defaultManager] removeItemAtURL:archive error:nil];
  [call resolve];
  if (immediate) [self setServerBasePath:startPage.path];
}

- (NSURL *)downloadArchive:(NSString *)identifier {
  if (![identifier isKindOfClass:[NSString class]] || identifier.length != 32 ||
      [identifier rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location != NSNotFound) {
    return nil;
  }
  NSURL *cache = [[[NSFileManager defaultManager] URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask] firstObject];
  NSURL *folder = [cache URLByAppendingPathComponent:@"codepush" isDirectory:YES];
  return [folder URLByAppendingPathComponent:[identifier stringByAppendingString:@".zip"]];
}

- (NSURL *)resumeFileForURL:(NSURL *)url archive:(NSURL *)archive {
  NSData *bytes = [url.absoluteString dataUsingEncoding:NSUTF8StringEncoding];
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
  NSMutableString *name = [NSMutableString string];
  for (NSUInteger i = 0; i < sizeof(digest); i++) [name appendFormat:@"%02x", digest[i]];
  return [[archive URLByDeletingLastPathComponent] URLByAppendingPathComponent:[name stringByAppendingString:@".resume"]];
}

- (void)downloadUpdate:(CAPPluginCall *)call {
  NSString *identifier = [call.options objectForKey:@"id"];
  NSURL *archive = [self downloadArchive:identifier];
  NSString *address = [call.options objectForKey:@"url"];
  NSURL *url = [address isKindOfClass:[NSString class]] ? [NSURL URLWithString:address] : nil;
  if (!archive || !url.host || ![url.scheme.lowercaseString isEqualToString:@"https"]) {
    [call reject:@"Invalid update download request." :nil :nil :@{}];
    return;
  }

  NSError *error;
  if (![[NSFileManager defaultManager] createDirectoryAtURL:[archive URLByDeletingLastPathComponent]
                                 withIntermediateDirectories:YES attributes:nil error:&error]) {
    [call reject:@"Could not create update download directory." :nil :error :@{}];
    return;
  }

  @synchronized (self) {
    if (self.downloads[identifier]) {
      [call reject:@"This update is already downloading." :nil :nil :@{}];
      return;
    }
    if (!self.downloadSession) {
      self.downloads = [NSMutableDictionary dictionary];
      NSURLSessionConfiguration *configuration = [NSURLSessionConfiguration ephemeralSessionConfiguration];
      configuration.timeoutIntervalForRequest = 60;
      configuration.timeoutIntervalForResource = 300;
      self.downloadSession = [NSURLSession sessionWithConfiguration:configuration delegate:self delegateQueue:nil];
    }
    CodePushDownload *download = [[CodePushDownload alloc] init];
    download.call = call;
    download.archive = archive;
    download.progress = [[call.options objectForKey:@"progress"] boolValue];
    download.resumeFile = [self resumeFileForURL:url archive:archive];
    NSData *resumeData = [NSData dataWithContentsOfURL:download.resumeFile];
    if (resumeData.length) {
      [[NSFileManager defaultManager] removeItemAtURL:download.resumeFile error:nil];
      download.task = [self.downloadSession downloadTaskWithResumeData:resumeData];
      download.resumed = YES;
    } else {
      NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
      [request setValue:@"identity" forHTTPHeaderField:@"Accept-Encoding"];
      download.task = [self.downloadSession downloadTaskWithRequest:request];
    }
    download.task.taskDescription = identifier;
    self.downloads[identifier] = download;
    [download.task resume];
  }
}

- (void)cancelDownload:(CAPPluginCall *)call {
  NSString *identifier = [call.options objectForKey:@"id"];
  @synchronized (self) {
    if (identifier && self.downloads[identifier]) {
      self.downloads[identifier].cancelled = YES;
      [self.downloads[identifier].task cancel];
    } else {
      NSString *address = [self getString:call field:@"url" defaultValue:nil];
      NSURL *archive = [self downloadArchive:identifier];
      NSURL *url = address ? [NSURL URLWithString:address] : nil;
      if (archive && url.host) [[NSFileManager defaultManager] removeItemAtURL:[self resumeFileForURL:url archive:archive] error:nil];
    }
  }
  [call resolve];
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
    completionHandler:(void (^)(NSURLRequest *))completionHandler {
  completionHandler([request.URL.scheme.lowercaseString isEqualToString:@"https"] ? request : nil);
}

- (CodePushDownload *)downloadForTask:(NSURLSessionTask *)task {
  @synchronized (self) {
    return self.downloads[task.taskDescription];
  }
}

- (void)URLSession:(NSURLSession *)session downloadTask:(NSURLSessionDownloadTask *)task
      didWriteData:(int64_t)bytesWritten totalBytesWritten:(int64_t)received
      totalBytesExpectedToWrite:(int64_t)total {
  CodePushDownload *download = [self downloadForTask:task];
  if (!download.progress) return;
  NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
  if (now - download.lastProgress < 0.1 && received != total) return;
  download.lastProgress = now;
  [self notifyListeners:@"codePushDownloadProgress" data:@{
    @"id": task.taskDescription, @"receivedBytes": @(received), @"totalBytes": @(MAX(0, total))
  }];
}

- (void)URLSession:(NSURLSession *)session downloadTask:(NSURLSessionDownloadTask *)task
      didFinishDownloadingToURL:(NSURL *)location {
  CodePushDownload *download = [self downloadForTask:task];
  if (!download) return;
  NSHTTPURLResponse *response = (NSHTTPURLResponse *)task.response;
  NSInteger status = response.statusCode;
  if (status != 200 && !(status == 206 && download.resumed)) {
    download.writeError = [NSError errorWithDomain:@"CodePushDownload" code:status userInfo:@{
      NSLocalizedDescriptionKey: [NSString stringWithFormat:@"HTTP %ld", (long)status]
    }];
    return;
  }
  NSError *error;
  if (status == 200 && response.expectedContentLength >= 0 && ![response valueForHTTPHeaderField:@"Content-Encoding"]) {
    NSNumber *size;
    if (![location getResourceValue:&size forKey:NSURLFileSizeKey error:&error] || size.longLongValue != response.expectedContentLength) {
      download.writeError = [NSError errorWithDomain:@"CodePushDownload" code:200 userInfo:@{
        NSLocalizedDescriptionKey: @"Incomplete update download."
      }];
      return;
    }
  }
  if (status == 206) {
    NSString *range = [response valueForHTTPHeaderField:@"Content-Range"];
    NSScanner *scanner = [NSScanner scannerWithString:range ?: @""];
    long long start, end, total;
    NSNumber *size;
    if (![scanner scanString:@"bytes" intoString:nil] || ![scanner scanLongLong:&start] ||
        ![scanner scanString:@"-" intoString:nil] || ![scanner scanLongLong:&end] ||
        ![scanner scanString:@"/" intoString:nil] || ![scanner scanLongLong:&total] ||
        !scanner.isAtEnd || start < 0 || start > end || total <= 0 || end != total - 1 ||
        ![location getResourceValue:&size forKey:NSURLFileSizeKey error:&error] || size.longLongValue != total) {
      download.writeError = [NSError errorWithDomain:@"CodePushDownload" code:206 userInfo:@{
        NSLocalizedDescriptionKey: @"Incomplete resumed update download."
      }];
      return;
    }
  }
  if (![[NSFileManager defaultManager] moveItemAtURL:location toURL:download.archive error:&error]) {
    download.writeError = error;
  }
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  CodePushDownload *download;
  @synchronized (self) {
    download = self.downloads[task.taskDescription];
    if (!download) return;
    NSData *resumeData = error.userInfo[NSURLSessionDownloadTaskResumeData];
    if (!download.cancelled && [resumeData isKindOfClass:[NSData class]] && resumeData.length &&
        !download.writeError && (!download.resumed || task.countOfBytesReceived > 0)) {
      [resumeData writeToURL:download.resumeFile options:NSDataWritingAtomic error:nil];
    }
    [self.downloads removeObjectForKey:task.taskDescription];
    if (self.downloads.count == 0) {
      [self.downloadSession finishTasksAndInvalidate];
      self.downloadSession = nil;
    }
  }
  NSError *failure = error ?: download.writeError;
  if (download.cancelled && !failure) failure = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCancelled userInfo:nil];
  if (failure) {
    [[NSFileManager defaultManager] removeItemAtURL:download.archive error:nil];
    [download.call reject:@"Update download failed." :nil :failure :@{}];
  } else {
    [download.call resolve:@{@"value": download.archive.absoluteString}];
  }
}

- (void)reportFailed:(CAPPluginCall *)call {
  NSDictionary *statusReportDict = [call.options objectForKey:@"statusReport"];
  if (statusReportDict) {
    StatusReport *report = [[StatusReport alloc] initWithDictionary:statusReportDict];
    if ([call.options[@"sendNow"] boolValue]) {
      [CodePushReportingManager reportStatus:report withWebView:self.webView];
    } else {
      [CodePushReportingManager saveFailedReport:report];
    }
  }
  [call resolve];
}

- (void)reportSucceeded:(CAPPluginCall *)call {
  NSDictionary *statusReportDict = [call.options objectForKey:@"statusReport"];
  if (statusReportDict) {
    [CodePushReportingManager
        saveSuccessfulReport:[[StatusReport alloc]
                                 initWithDictionary:statusReportDict]];
  }
  [call resolve];
}

- (void)restartApplication:(CAPPluginCall *)call {
  [call resolve];

  /* Callback before navigating */
  CodePushPackageMetadata *deployedPackageMetadata =
      [CodePushPackageManager getCurrentPackageMetadata];
  if (deployedPackageMetadata && deployedPackageMetadata.localPath &&
      [self getStartPageURLForLocalPackage:deployedPackageMetadata.localPath]) {
    InstallOptions *pendingInstall = [CodePushPackageManager getPendingInstall];
    if (!pendingInstall || [self activatePending]) [self loadPackage:deployedPackageMetadata.localPath];
  } else {
    [self loadStoreVersion];
  }
}

- (void)markUpdate {
  didUpdate = YES;
  [CodePushPackageManager markInstallNeedsConfirmation];
}

- (void)mergeDiff:(CAPPluginCall *)call {
  NSString *candidate = [self getString:call field:@"candidate" defaultValue:nil];
  NSArray *removed = call.options[@"deletedFiles"];
  if (!candidate || ![removed isKindOfClass:NSArray.class]) { [call reject:@"Invalid differential update." :nil :nil :@{}]; return; }
  for (id value in removed) if (![value isKindOfClass:NSString.class]) { [call reject:@"Invalid deletion list." :nil :nil :@{}]; return; }
  CodePushPackageMetadata *base = [CodePushPackageManager getPendingInstall] ?
      [CodePushPackageManager getOldPackageMetadata] : [CodePushPackageManager getCurrentPackageMetadata];
  NSURL *data = [[NSFileManager defaultManager] URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    NSError *error = nil;
    if ([ZipHelper mergeIn:data candidate:candidate baseline:base.localPath removed:removed error:&error]) [call resolve];
    else [call reject:@"Could not prepare differential update." :nil :error :@{}];
  });
}

- (BOOL)activatePending {
  CodePushPackageMetadata *current = [CodePushPackageManager getCurrentPackageMetadata];
  if (![self getStartPageURLForLocalPackage:current.localPath]) {
    self.navigation = nil;
    self.activationFailed = ![CodePushPackageManager revertToPreviousVersion:nil];
    CodePushPackageMetadata *previous = [CodePushPackageManager getCurrentPackageMetadata];
    if (self.activationFailed || ![self loadPackage:previous.localPath]) [self loadStoreVersion];
    return NO;
  }
  self.activationFailed = ![CodePushPackageManager transitionToConfirmed:NO error:nil];
  if (!self.activationFailed) didUpdate = YES;
  return !self.activationFailed;
}

- (void)preInstall:(CAPPluginCall *)call {
  NSString *location = [self getString:call
                                 field:@"startLocation"
                          defaultValue:nil];
  if (nil == location) {
    [call reject:@"Cannot read the start URL.":nil:nil:@{}];
  } else {
    NSURL *URL = [self getStartPageURLForLocalPackage:location];
    if (URL) {
      [call resolve];
    } else {
      [call reject:@"Could not find start page in package.":nil:nil:@{}];
    }
  }
}

- (void)getServerURL:(CAPPluginCall *)call {
  [self sendResultForPreference:@"SERVER_URL" call:call];
}

- (void)getDeploymentKey:(CAPPluginCall *)call {
  [self sendResultForPreference:DeploymentKeyPreference call:call];
}

- (void)getNativeBuildTime:(CAPPluginCall *)call {
  NSString *timeStamp = [Utilities getApplicationTimestamp];
  [call resolve:@{@"value" : timeStamp}];
}

- (void)getDataEntryType:(CAPPluginCall *)call {
  NSString *relativePath = [self getString:call field:@"path" defaultValue:nil];
  if (relativePath == nil) {
    [call resolve:@{@"value" : [NSNull null]}];
    return;
  }

  NSString *documentsDirectory =
      NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask,
                                          YES)[0];
  NSString *absolutePath =
      [documentsDirectory stringByAppendingPathComponent:relativePath];
  BOOL isDirectory = NO;
  BOOL exists =
      [[NSFileManager defaultManager] fileExistsAtPath:absolutePath
                                           isDirectory:&isDirectory];
  if (!exists) {
    [call resolve:@{@"value" : [NSNull null]}];
    return;
  }

  [call resolve:@{@"value" : isDirectory ? @"directory" : @"file"}];
}

- (void)sendResultForPreference:(NSString *)preferenceName
                           call:(CAPPluginCall *)call {
  NSString *preferenceValue = [[self getConfig] getString:preferenceName :nil];
  // length of NIL is zero
  if ([preferenceValue length] > 0) {
    [call resolve:@{@"value" : preferenceValue}];
  } else {
    [call reject:[NSString stringWithFormat:@"Could not find preference %@",
                                            preferenceName
    ]:nil:nil:@{}];
  }
}

- (void)dealloc {
  [[NSNotificationCenter defaultCenter] removeObserver:self];
}

- (BOOL)clearDeploymentsIfBinaryUpdated {
  // check if we have a deployed package
  CodePushPackageMetadata *deployedPackageMetadata =
      [CodePushPackageManager getCurrentPackageMetadata];
  if (deployedPackageMetadata) {
    NSString *deployedPackageNativeBuildTime =
        deployedPackageMetadata.nativeBuildTime;
    NSString *applicationBuildTime = [Utilities getApplicationTimestamp];

    NSString *deployedPackageVersion = deployedPackageMetadata.appVersion;
    NSString *applicationVersion = [Utilities getApplicationVersion];

    if (deployedPackageNativeBuildTime != nil && applicationBuildTime != nil &&
        deployedPackageVersion != nil && applicationVersion != nil) {
      if (![deployedPackageNativeBuildTime
              isEqualToString:applicationBuildTime] ||
          ![deployedPackageVersion isEqualToString:applicationVersion]) {
        // package version is incompatible with installed native version
        if (![CodePushPackageManager cleanDeployments]) return NO;
        [CodePushPackageManager clearFailedUpdates];
        [CodePushPackageManager clearPendingInstall];
        [CodePushPackageManager clearInstallNeedsConfirmation];
        [CodePushPackageManager clearBinaryFirstRunFlag];
      }
    }
  }
  return YES;
}

- (void)navigateToLocalDeploymentIfExists {
  CodePushPackageMetadata *deployedPackageMetadata =
      [CodePushPackageManager getCurrentPackageMetadata];
  if (deployedPackageMetadata && deployedPackageMetadata.localPath) {
    [self redirectStartPageToURL:deployedPackageMetadata.localPath];
  }
}

- (void)load {
  NSString *script = ZipHelper.readyScript;
  if (script) {
    WKUserScript *ready = [[WKUserScript alloc] initWithSource:script injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];
    [self.webView.configuration.userContentController addUserScript:ready];
  }
  // register for "on resume", "on pause" notifications
  if (![self clearDeploymentsIfBinaryUpdated]) {
    self.activationFailed = YES;
    [self loadStoreVersion];
    return;
  }
  [CodePushPackageManager pruneUnreferencedVersions];
  [[NSNotificationCenter defaultCenter]
      addObserver:self
         selector:@selector(applicationWillEnterForeground)
             name:UIApplicationWillEnterForegroundNotification
           object:nil];
  [[NSNotificationCenter defaultCenter]
      addObserver:self
         selector:@selector(applicationWillResignActive)
             name:UIApplicationWillResignActiveNotification
           object:nil];
  InstallOptions *pendingInstall = [CodePushPackageManager getPendingInstall];
  if (pendingInstall && ![self activatePending]) return;
  self.activationFailed = !pendingInstall && ![self handleUnconfirmedInstall];
  if (self.activationFailed || (rollbackStatusReport && ![CodePushPackageManager getCurrentPackageMetadata])) {
    [self loadStoreVersion];
  } else {
    [self navigateToLocalDeploymentIfExists];
  }
}

- (void)applicationWillEnterForeground {
  InstallOptions *pendingInstall = [CodePushPackageManager getPendingInstall];
  // calculate the duration that the app was in the background
  long durationInBackground =
      lastResignedDate ? [[NSDate date] timeIntervalSinceDate:lastResignedDate]
                       : 0;
  if (pendingInstall && pendingInstall.installMode == ON_NEXT_RESUME &&
      durationInBackground >= pendingInstall.minimumBackgroundDuration) {
    CodePushPackageMetadata *deployedPackageMetadata =
        [CodePushPackageManager getCurrentPackageMetadata];
    if (deployedPackageMetadata && deployedPackageMetadata.localPath) {
      if ([self activatePending]) [self loadPackage:deployedPackageMetadata.localPath];
    }
  } else if ([CodePushReportingManager hasFailedReport]) {
    [CodePushReportingManager flush:self.webView];
  }
}

- (void)applicationWillResignActive {
  // Save the current time so that when the app is later resumed, we can detect
  // how long it was in the background
  lastResignedDate = [NSDate date];
}

- (BOOL)loadPackage:(NSString *)packageLocation {
  NSURL *URL = [self getStartPageURLForLocalPackage:packageLocation];
  if (URL) {
    [self setServerBasePath:URL.path];
    return YES;
  }

  return NO;
}

- (void)loadURL:(NSURL *)url {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
  });
}

+ (NSString *)getCurrentServerBasePath {
  return specifiedServerPath;
}

- (void)setServerBasePath:(NSString *)serverPath {
  specifiedServerPath = serverPath;
  NSMutableArray *urlPathComponents = [serverPath pathComponents].mutableCopy;
  [urlPathComponents removeLastObject];
  NSString *serverBasePath = [urlPathComponents componentsJoinedByString:@"/"];

  NSString *target = [self getStartPageURLForLocalPackage:[CodePushPackageManager getCurrentPackageMetadata].localPath].path;
  NSString *token = [CodePushPackageManager installNeedsConfirmation] && [target isEqual:serverPath] ? NSUUID.UUID.UUIDString : nil;
  self.navigation = token;
  dispatch_async(dispatch_get_main_queue(), ^{
    [self.bridge setServerBasePath:serverBasePath];
    NSURLComponents *url = [NSURLComponents componentsWithURL:self.bridge.config.serverURL resolvingAgainstBaseURL:NO];
    if (token) url.queryItems = [(url.queryItems ?: @[]) arrayByAddingObject:[NSURLQueryItem queryItemWithName:@"codePushNavigation" value:token]];
    [self.webView loadRequest:[NSURLRequest requestWithURL:url.URL]];
  });
}

- (void)loadStoreVersion {
  NSString *mainPageLocation = [[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:@"public/index.html"];
  if ([[NSFileManager defaultManager] fileExistsAtPath:mainPageLocation]) {
    [self setServerBasePath:mainPageLocation];
  }
}

- (NSString *)getConfigLaunchUrl {
  //    CDVConfigParser* delegate = [[CDVConfigParser alloc] init];
  //    NSString* configPath = [[NSBundle mainBundle] pathForResource:@"config"
  //    ofType:@"xml"]; NSURL* configUrl = [NSURL fileURLWithPath:configPath];
  //
  //    NSXMLParser* configParser = [[NSXMLParser alloc]
  //    initWithContentsOfURL:configUrl]; [configParser setDelegate:((id <
  //    NSXMLParserDelegate >)delegate)]; [configParser parse];
  // TODO: implement me
  return @"http://localhost";
}

- (NSURL *)getStartPageURLForLocalPackage:(NSString *)packageLocation {
  if (packageLocation) {
    NSString *libraryLocation = [NSSearchPathForDirectoriesInDomains(
        NSDocumentDirectory, NSUserDomainMask, YES) objectAtIndex:0];
    NSArray *realLocationArray =
        @[ libraryLocation, packageLocation, @"public/index.html" ];
    NSString *realStartPageLocation =
        [NSString pathWithComponents:realLocationArray];
    BOOL directory = NO;
    if ([[NSFileManager defaultManager] fileExistsAtPath:realStartPageLocation isDirectory:&directory] && !directory) {
      // Fixes WKWebView unable to load start page from CodePush update
      // directory
      NSString *scheme = [self getAppScheme];
      if ([Utilities CDVWebViewEngineAvailable] &&
          ([realStartPageLocation hasPrefix:@"/_app_file_"] == NO) &&
          !([scheme isEqualToString:@"file"] || scheme == nil)) {
        realStartPageLocation =
            [@"/_app_file_" stringByAppendingString:realStartPageLocation];
      }
      return [NSURL fileURLWithPath:realStartPageLocation];
    }
  }

  return nil;
}

- (void)redirectStartPageToURL:(NSString *)packageLocation {
  NSURL *URL = [self getStartPageURLForLocalPackage:packageLocation];
  if (URL) {
    [self setServerBasePath:URL.path];
  }
}

- (void)isFailedUpdate:(CAPPluginCall *)call {
  NSString *packageHash = [self getString:call
                                    field:@"packageHash"
                             defaultValue:nil];
  if (nil == packageHash) {
    [call reject:@"Invalid package hash parameter.":nil:nil:@{}];
  } else {
    BOOL failedHash = [CodePushPackageManager isFailedHash:packageHash];
    [call resolve:@{@"value" : failedHash ? @1 : @0}];
  }
}

- (void)isFirstRun:(CAPPluginCall *)call {
  BOOL isFirstRun = NO;

  NSString *packageHash = [self getString:call
                                    field:@"packageHash"
                             defaultValue:nil];
  CodePushPackageMetadata *currentPackageMetadata =
      [CodePushPackageManager getCurrentPackageMetadata];
  if (currentPackageMetadata) {
    isFirstRun =
        (nil != packageHash && [packageHash length] > 0 &&
         [packageHash isEqualToString:currentPackageMetadata.packageHash] &&
         didUpdate);
  }

  [call resolve:@{@"value" : isFirstRun ? @1 : @0}];
}

- (void)isPendingUpdate:(CAPPluginCall *)call {
  InstallOptions *pendingInstall = [CodePushPackageManager getPendingInstall];
  [call resolve:@{@"value" : pendingInstall ? @1 : @0}];
}

- (void)getAppVersion:(CAPPluginCall *)call {
  NSString *version = [Utilities getApplicationVersion];
  [call resolve:@{@"value" : version}];
}

- (NSString *)getAppScheme {
  NSString *scheme = [[self getConfig] getString:@"scheme" :nil];
  return scheme;
}

- (void)unzip:(CAPPluginCall *)call {
  NSString *zipFile = [self getString:call field:@"zipFile" defaultValue:nil];
  NSURL *zipURL = [NSURL URLWithString:zipFile];
  NSString *unzipPath = [self getString:call
                                  field:@"targetDirectory"
                           defaultValue:nil];
  NSURL *unzipURL = [NSURL URLWithString:unzipPath];
  // https://stackoverflow.com/questions/37564303/unzip-a-file-using-ssziparchive-not-extracting-the-contents-of-the-file
  // It require NSURL path (not absoluteString - start with file://)
  NSError *error = nil;
  BOOL result = [ZipHelper unzipAt:zipURL.path
                                to:unzipURL.path
                         overwrite:YES
                             error:&error];
  if (result) {
    [call resolve];
  } else {
    [call reject:@"Failed to unzip":nil:error:@{}];
  }
}

@end
