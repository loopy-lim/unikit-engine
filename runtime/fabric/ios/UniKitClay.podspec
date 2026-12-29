Pod::Spec.new do |s|
  s.name = 'UniKitClay'
  s.version = '__UNIKIT_VERSION__'
  s.summary = 'Presents a mounted React Native Fabric surface with Lynx and Clay.'
  s.homepage = 'https://github.com/loopy-lim/unikit-engine'
  s.license = { :type => 'See bundled notices', :text => 'See the notices in the app clay directory.' }
  s.author = 'UniKit'
  s.source = { :git => 'https://github.com/loopy-lim/unikit-engine.git', :tag => s.version.to_s }
  s.platform = :ios, '__MIN_IOS__'
  s.source_files = 'Sources/*.{h,mm}'
  s.private_header_files = 'Sources/*.h'
  s.vendored_libraries = 'libunikit_ios_host.a'
  s.static_framework = true
  s.frameworks = 'UIKit', 'Foundation', 'QuartzCore', 'CoreGraphics'
  s.user_target_xcconfig = { 'OTHER_LDFLAGS' => '$(inherited) -ObjC' }
end
