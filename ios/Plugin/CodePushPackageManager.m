#import "CodePushPackageManager.h"
#import "CodePushPackageMetadata.h"
#import "InstallOptions.h"

@implementation CodePushPackageManager

NSString* const BinaryHashKey = @"BINARY_HASH";
NSString* const FailedUpdatesKey = @"FAILED_UPDATES";
NSString* const PendingInstallKey = @"PENDING_INSTALL";
NSString* const NotConfirmedInstallKey = @"NOT_CONFIRMED_INSTALL";
NSString* const IsBinaryFirstRunKey = @"FIRST_RUN";
NSString* const OldPackageManifestName = @"oldPackage.json";
NSString* const CurrentPackageManifestName = @"currentPackage.json";
static NSString *const Activation = @"codePushInstallMode";
static NSString *const MinBackground = @"codePushMinimumBackgroundDuration";

+ (NSURL *)manifestURL:(NSString *)name {
    NSURL *documents = [[[NSFileManager defaultManager] URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask] firstObject];
    return [[documents URLByAppendingPathComponent:@"codepush"] URLByAppendingPathComponent:name];
}

+ (NSMutableDictionary *)manifestAtURL:(NSURL *)url error:(NSError **)error {
    NSData *data = [NSData dataWithContentsOfURL:url options:0 error:error];
    id manifest = data ? [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingMutableContainers error:error] : nil;
    return [manifest isKindOfClass:[NSMutableDictionary class]] ? manifest : nil;
}

+ (BOOL)writeManifest:(NSDictionary *)manifest toURL:(NSURL *)url error:(NSError **)error {
    NSData *data = [NSJSONSerialization dataWithJSONObject:manifest options:0 error:error];
    return data && [data writeToURL:url options:NSDataWritingAtomic error:error];
}

+ (BOOL)installManifest:(NSString *)metadata options:(InstallOptions *)options error:(NSError **)error {
    NSURL *current = [self manifestURL:CurrentPackageManifestName];
    NSURL *backup = [self manifestURL:OldPackageManifestName];
    NSMutableDictionary *next = [NSJSONSerialization JSONObjectWithData:[metadata dataUsingEncoding:NSUTF8StringEncoding]
        options:NSJSONReadingMutableContainers error:error];
    if (![next isKindOfClass:[NSMutableDictionary class]]) return NO;
    if (![self getPendingInstall] && [[NSFileManager defaultManager] fileExistsAtPath:current.path]) {
        NSMutableDictionary *stable = [self manifestAtURL:current error:error];
        if (!stable) return NO;
        stable[Activation] = @(-1);
        if (![self writeManifest:stable toURL:backup error:error]) return NO;
    } else if (![[NSFileManager defaultManager] fileExistsAtPath:current.path] &&
               [[NSFileManager defaultManager] fileExistsAtPath:backup.path] &&
               ![[NSFileManager defaultManager] removeItemAtURL:backup error:error]) {
        return NO;
    }
    next[Activation] = @(options.installMode);
    next[MinBackground] = @(options.minimumBackgroundDuration);
    return [self writeManifest:next toURL:current error:error];
}

+ (BOOL)transitionToConfirmed:(BOOL)confirmed error:(NSError **)error {
    NSURL *current = [self manifestURL:CurrentPackageManifestName];
    NSMutableDictionary *manifest = [self manifestAtURL:current error:error];
    if (!manifest && [[NSFileManager defaultManager] fileExistsAtPath:current.path]) return NO;
    if (manifest[Activation]) {
        manifest[Activation] = confirmed ? @(-1) : @(IMMEDIATE);
        return [self writeManifest:manifest toURL:current error:error];
    }
    if (confirmed) [self clearInstallNeedsConfirmation];
    else {
        [self markInstallNeedsConfirmation];
        [self clearPendingInstall];
    }
    return YES;
}

+(void)cleanOldPackage {
    CodePushPackageMetadata* oldMetadata = [self getOldPackageMetadata];

    // delete the package folder
    if (oldMetadata.localPath && ![oldMetadata.localPath isEqualToString:[self getCurrentPackageMetadata].localPath]) {
        [self cleanPackageDirectory:oldMetadata];
    }

    // delete the downloads folder
    [self cleanDownloads];
}

+(void)cleanDownloads {
    NSString* documentLocation = [NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES) objectAtIndex:0];
    NSArray* downloadFolderArray = @[documentLocation, @"codepush", @"download"];
    NSString* downloadFolderLocation = [NSString pathWithComponents:downloadFolderArray];
    if ([[NSFileManager defaultManager] fileExistsAtPath: downloadFolderLocation]) {
        [[NSFileManager defaultManager] removeItemAtPath:downloadFolderLocation error:nil];
    }
}

+(void)cleanPackageDirectory:(CodePushPackageMetadata*)packageMetadata {
    NSString* documentLocation = [NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES) objectAtIndex:0];

    if (nil != packageMetadata && nil != packageMetadata.localPath) {
        // delete the package folder
        NSArray* oldPackageDir = @[documentLocation, packageMetadata.localPath];
        NSString* oldPackageDirPath = [NSString pathWithComponents:oldPackageDir];
        if ([[NSFileManager defaultManager] fileExistsAtPath: oldPackageDirPath]) {
            [[NSFileManager defaultManager] removeItemAtPath:oldPackageDirPath error:nil];
        }
    }
}

+ (BOOL)removeIfPresent:(NSURL *)url {
    NSFileManager *fm = NSFileManager.defaultManager;
    if (![fm fileExistsAtPath:url.path]) return YES;
    NSError *error = nil;
    if ([fm removeItemAtURL:url error:&error]) return YES;
    NSLog(@"[CodePush] Deployment cleanup failed (%ld).", (long)error.code);
    return NO;
}

+ (BOOL)cleanDeployments {
    NSURL *current = [self manifestURL:CurrentPackageManifestName];
    return [self removeIfPresent:current] && [self removeIfPresent:[self manifestURL:OldPackageManifestName]] &&
        [self removeIfPresent:current.URLByDeletingLastPathComponent];
}

+ (void)pruneUnreferencedVersions {
    NSFileManager *fm = NSFileManager.defaultManager;
    NSURL *currentURL = [self manifestURL:CurrentPackageManifestName], *oldURL = [self manifestURL:OldPackageManifestName];
    NSString *current = [self getCurrentPackageMetadata].localPath, *backup = [self getOldPackageMetadata].localPath;
    if ((!current && [fm fileExistsAtPath:currentURL.path]) || (!backup && [fm fileExistsAtPath:oldURL.path])) return;
    NSURL *versions = [currentURL.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"deploy/versions"];
    for (NSURL *candidate in [fm contentsOfDirectoryAtURL:versions includingPropertiesForKeys:nil options:0 error:nil]) {
        NSString *name = candidate.lastPathComponent;
        if ([name rangeOfString:@"^[0-9a-f]{32}$" options:NSRegularExpressionSearch].location == NSNotFound) continue;
        NSString *path = [@"codepush/deploy/versions" stringByAppendingPathComponent:name];
        if (![current isEqual:path] && ![backup isEqual:path]) [self removeIfPresent:candidate];
    }
}


+ (NSString*)getCachedBinaryHash {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    NSString* cachedBinaryHash = [preferences objectForKey:BinaryHashKey];
    return cachedBinaryHash;
}

+ (void)saveBinaryHash:(NSString*)binaryHash {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    [preferences setObject:binaryHash forKey:BinaryHashKey];
    [preferences synchronize];
}

+ (CodePushPackageMetadata*)getOldPackageMetadata {
    return [self readPackageManifest:OldPackageManifestName];
}

+ (CodePushPackageMetadata*)getCurrentPackageMetadata {
    return [self readPackageManifest:CurrentPackageManifestName];
}

+ (BOOL)isFailedHash:(NSString*)packageHash {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    NSMutableArray* failedUpdates = [preferences objectForKey:FailedUpdatesKey];
    return (nil != failedUpdates && [failedUpdates containsObject:packageHash]);
}

+ (void)saveFailedUpdate:(NSString *)packageHash {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    NSMutableArray* failedUpdates = [[preferences objectForKey:FailedUpdatesKey] mutableCopy];
    if (nil == failedUpdates) {
        failedUpdates = [[NSMutableArray alloc] init];
    }

    [failedUpdates addObject:packageHash];
    [preferences setObject:failedUpdates forKey:FailedUpdatesKey];
    [preferences synchronize];
}

+ (void)clearFailedUpdates {
    NSUserDefaults *preferences = [NSUserDefaults standardUserDefaults];
    [preferences removeObjectForKey:FailedUpdatesKey];
}

+ (void)savePendingInstall:(InstallOptions *)installOptions {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    NSData* serializedPendingInstall = [NSKeyedArchiver archivedDataWithRootObject:installOptions];
    [preferences setObject:serializedPendingInstall forKey:PendingInstallKey];
    [preferences synchronize];
}

+ (InstallOptions*)getPendingInstall{
    NSDictionary *current = [self manifestAtURL:[self manifestURL:CurrentPackageManifestName] error:nil];
    if (current[Activation]) {
        NSInteger mode = [current[Activation] integerValue];
        if (mode != ON_NEXT_RESTART && mode != ON_NEXT_RESUME) return nil;
        InstallOptions *options = [[InstallOptions alloc] init];
        options.installMode = mode;
        options.minimumBackgroundDuration = [current[MinBackground] intValue];
        return options;
    }
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    NSData* serializedPendingInstall = [[preferences objectForKey:PendingInstallKey] mutableCopy];
    if (serializedPendingInstall) {
        InstallOptions* pendingInstall = [NSKeyedUnarchiver unarchiveObjectWithData:serializedPendingInstall];
        return pendingInstall;
    }

    return nil;
}

+ (void)clearPendingInstall {
    NSUserDefaults *preferences = [NSUserDefaults standardUserDefaults];
    [preferences removeObjectForKey:PendingInstallKey];
}

+ (void)clearBinaryFirstRunFlag {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    [preferences removeObjectForKey:IsBinaryFirstRunKey];
    [preferences synchronize];
}

+ (void)markBinaryFirstRunFlag {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    [preferences setBool:YES forKey:IsBinaryFirstRunKey];
    [preferences synchronize];
}

+ (BOOL)isBinaryFirstRun {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    BOOL firstRunFlagSet = [preferences boolForKey:IsBinaryFirstRunKey];
    return !firstRunFlagSet;
}

+ (void)markInstallNeedsConfirmation {
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    [preferences setBool:YES forKey:NotConfirmedInstallKey];
    [preferences synchronize];
}

+ (BOOL)installNeedsConfirmation {
    NSNumber *mode = [self manifestAtURL:[self manifestURL:CurrentPackageManifestName] error:nil][Activation];
    if (mode) return mode.integerValue == IMMEDIATE;
    NSUserDefaults* preferences = [NSUserDefaults standardUserDefaults];
    BOOL notConfirmedInstall = [preferences boolForKey:NotConfirmedInstallKey];
    return notConfirmedInstall;
}

+ (void)clearInstallNeedsConfirmation {
    NSUserDefaults *preferences = [NSUserDefaults standardUserDefaults];
    [preferences removeObjectForKey:NotConfirmedInstallKey];
}

+ (CodePushPackageMetadata*)readPackageManifest:(NSString*)manifestName {
    // check if the file exists
    NSString* manifestLocation = [self manifestURL:manifestName].path;
    if ([[NSFileManager defaultManager] fileExistsAtPath:manifestLocation]) {
        // read the package manifest
        NSString* content = [NSString stringWithContentsOfFile:manifestLocation encoding:NSUTF8StringEncoding  error:NULL];
        if (content != nil) {
            // parse the content
            return [CodePushPackageMetadata parsePackageManifest:content];
        }
    }

    return nil;

}

+ (BOOL)revertToPreviousVersion:(NSError **)error {
    CodePushPackageMetadata* failedMetadata = [self getCurrentPackageMetadata];
    NSURL *current = [self manifestURL:CurrentPackageManifestName];
    NSURL *backup = [self manifestURL:OldPackageManifestName];
    NSString *stablePath = nil;
    if ([[NSFileManager defaultManager] fileExistsAtPath:backup.path]) {
        NSMutableDictionary *stable = [self manifestAtURL:backup error:error];
        stablePath = stable[@"localPath"];
        if (!stablePath.length) return NO;
        stable[Activation] = @(-1);
        if (![self writeManifest:stable toURL:current error:error]) return NO;
    } else if ([[NSFileManager defaultManager] fileExistsAtPath:current.path] &&
               ![[NSFileManager defaultManager] removeItemAtURL:current error:error]) {
        return NO;
    }
    [self clearInstallNeedsConfirmation];
    [self clearPendingInstall];
    if (failedMetadata && ![stablePath isEqualToString:failedMetadata.localPath]) {
        if (failedMetadata.packageHash) [self saveFailedUpdate:failedMetadata.packageHash];
        [self cleanPackageDirectory:failedMetadata];
    }
    [self cleanDownloads];
    return YES;
}

@end
