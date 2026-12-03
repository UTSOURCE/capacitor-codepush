  require 'json'

  package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

  Pod::Spec.new do |s|
    s.name = 'CapCodepush'
    s.version = package['version']
    s.summary = package['description']
    s.license = package['license']
    s.homepage = package['homepage']
    s.author = package['author']
    s.source = { :git => 'https://github.com/UTSOURCE/capacitor-codepush.git', :tag => s.version.to_s }
    s.source_files = 'ios/Plugin/**/*.{swift,h,m,c,cc,mm,cpp}', 'ios/ZipFoundationSupport/**/*.{swift,h,m,c,cc,mm,cpp}'
    s.resource_bundles = { 'CodePushBridge' => ['ios/ZipFoundationSupport/Bridge/public/codepush-ready.js'] }
    s.ios.deployment_target = '16.0'
    s.dependency 'Capacitor', '~> 9.0'
    s.dependency 'ZIPFoundation', '~> 0.9.21'
    s.swift_version = '5.0'
  end
