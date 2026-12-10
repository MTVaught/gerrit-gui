require 'digest'
require 'yaml'

version, directory, *platforms = ARGV
prefix = "gerrit-review-board-#{version}"
manifests = {
  'linux' => ['latest-linux.yml', ["#{prefix}-linux-x86_64.AppImage"]],
  'mac' => ['latest-mac.yml', %w[x64 arm64].product(%w[dmg zip]).map { |arch, ext| "#{prefix}-mac-#{arch}.#{ext}" }],
  'win' => ['latest.yml', ["#{prefix}-win-x64.exe"]]
}

platforms.each do |platform|
  name, installers = manifests.fetch(platform)
  manifest = YAML.safe_load_file(File.join(directory, name))
  abort "#{name}: expected version #{version}" unless manifest.fetch('version') == version

  files = manifest.fetch('files')
  abort "#{name}: installer names do not match the release" unless files.map { |file| file.fetch('url') }.sort == installers.sort

  files.each do |file|
    installer = file.fetch('url')
    path = File.join(directory, installer)
    if file.fetch('size') != File.size(path) || file.fetch('sha512') != Digest::SHA512.file(path).base64digest
      abort "#{name}: size or SHA-512 does not match #{installer}"
    end
  end

  primary = files.find { |file| file.fetch('url') == manifest.fetch('path') }
  abort "#{name}: primary installer does not match files" unless primary && primary.fetch('sha512') == manifest.fetch('sha512')

  puts "#{name}: verified version, installer names, sizes, and SHA-512"
end
