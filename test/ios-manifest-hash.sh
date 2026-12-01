#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Compare the native implementation with the publisher's UTF-8 JSON format.
xcrun --sdk macosx clang -fobjc-arc -framework Foundation -Iios/Plugin \
  ios/Plugin/UpdateHashUtils.m -x objective-c - -o "$work/check" <<'OBJC'
#import "UpdateHashUtils.h"
#include <stdio.h>
int main(int argc, const char **argv) {
    @autoreleasepool {
        NSError *error = nil;
        NSString *digest = [UpdateHashUtils getHashForPath:@(argv[1]) error:&error];
        if (!digest || error) return 1;
        puts(digest.UTF8String);
    }
}
OBJC

node - "$work" <<'JS'
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const work = process.argv[2];
const dir = path.join(work, 'public');
mkdirSync(path.join(dir, 'nested'), { recursive: true });
const hash = value => createHash('sha256').update(value).digest('hex');
const manifest = [];
for (const file of ['nested/base.txt', 'nested/中文 空格.txt', 'nested/🚀.txt']) {
    writeFileSync(path.join(dir, file), 'content');
    manifest.push('public/' + file + ':' + hash('content'));
    const expected = hash(JSON.stringify(manifest.sort()));
    const actual = execFileSync(path.join(work, 'check'), [dir], { encoding: 'utf8' }).trim();
    if (actual !== expected) throw new Error('Manifest mismatch after adding ' + file);
}
JS
