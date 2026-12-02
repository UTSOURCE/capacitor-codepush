#import "CodePushPackageMetadata.h"
#import "InstallOptions.h"
#import <Foundation/Foundation.h>

@interface CodePushPackageManager : NSObject

+ (void)cleanOldPackage;
+ (BOOL)revertToPreviousVersion:(NSError **)error;
+ (BOOL)installManifest:(NSString *)metadata options:(InstallOptions *)options error:(NSError **)error;
+ (BOOL)transitionToConfirmed:(BOOL)confirmed error:(NSError **)error;
+ (CodePushPackageMetadata *)getCurrentPackageMetadata;
+ (CodePushPackageMetadata *)getOldPackageMetadata;
+ (void)clearFailedUpdates;
+ (BOOL)cleanDeployments;
+ (void)pruneUnreferencedVersions;
+ (NSString *)getCachedBinaryHash;
+ (void)saveBinaryHash:(NSString *)binaryHash;
+ (BOOL)isFailedHash:(NSString *)packageHash;
+ (void)savePendingInstall:(InstallOptions *)installOptions;
+ (InstallOptions *)getPendingInstall;
+ (void)clearPendingInstall;
+ (void)markInstallNeedsConfirmation;
+ (BOOL)installNeedsConfirmation;
+ (void)clearInstallNeedsConfirmation;
+ (void)clearBinaryFirstRunFlag;
+ (void)markBinaryFirstRunFlag;
+ (BOOL)isBinaryFirstRun;

@end
