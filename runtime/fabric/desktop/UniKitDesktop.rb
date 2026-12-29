require 'json'

def unikit_desktop_install(installer)
  original = File.realpath(JSON.parse(File.read(File.join(__dir__, 'original.json'))))
  source = File.join(__dir__, 'RCTMountingManager.mm')
  library = File.join(__dir__, 'libunikit_fabric_desktop.a')
  targets = installer.pods_project.targets.select { |target| target.name == 'React-RCTFabric' }
  raise 'Expected one React-RCTFabric source target' unless targets.size == 1
  target = targets.first
  files = target.source_build_phase.files.select do |file|
    ref = file.file_ref
    ref && ref.path.end_with?('RCTMountingManager.mm') && File.realpath(ref.real_path) == original
  end
  raise 'Expected one installed RCTMountingManager.mm' unless files.size == 1
  files.first.file_ref = installer.pods_project.main_group.new_file(source)
  target.build_configurations.each do |config|
    settings = config.build_settings
    settings['HEADER_SEARCH_PATHS'] = Array(settings.fetch('HEADER_SEARCH_PATHS', '$(inherited)')) + [%Q{"#{File.dirname(original)}"}]
    if target.product_type == 'com.apple.product-type.framework'
      settings['OTHER_LDFLAGS'] = Array(settings.fetch('OTHER_LDFLAGS', '$(inherited)')) + [%Q{"#{library}"}]
    end
  end
  consumers = installer.aggregate_targets.select { |aggregate| aggregate.pod_targets.any? { |pod| pod.label == target.name } }
  raise 'No aggregate consumes React-RCTFabric' if consumers.empty?
  consumers.each do |aggregate|
    aggregate.xcconfigs.each_key do |name|
      path = aggregate.xcconfig_path(name)
      text = File.read(path)
      raise "Expected OTHER_LDFLAGS in #{path}" unless text.scan(/^OTHER_LDFLAGS\s*=/).size == 1
      File.write(path, text.sub(/^OTHER_LDFLAGS\s*=.*$/) { |flags| %Q{#{flags} "#{library}"} })
    end
  end
end
