require 'xcodeproj'

work, identifier = ARGV
abort 'Expected a temporary directory and a Fabric test ID' unless File.directory?(work) && identifier.match?(/\Adev\.unikit\.probe[a-f0-9]{16}\z/)
project = Xcodeproj::Project.new(File.join(work, 'Probe.xcodeproj'))
target = project.new_target(:ui_test_bundle, 'Probe', :ios, '15.1', nil, :swift)
target.build_configurations.each do |config|
  config.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  config.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "#{identifier}.uitests"
  config.build_settings['SWIFT_VERSION'] = '5.0'
end
source = File.read(File.join(__dir__, 'fabric-ios-ui.swift')).sub('__PROBE_IDENTIFIER__', identifier)
File.write(File.join(work, 'Probe.swift'), source)
target.add_file_references([project.main_group.new_file('Probe.swift')])
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target)
scheme.add_test_target(target)
scheme.save_as(project.path, 'Probe', true)
