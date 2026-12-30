module.exports = invoke => {
  function serviceFor(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Invalid Keychain options');
    for (const [key, value] of Object.entries(options)) {
      if (value === undefined || key === 'service') continue;
      if (key === 'authenticationPrompt' && value?.title === 'Authenticate to retrieve secret' &&
          value.cancel === 'Cancel' && Object.keys(value).length === 2) continue;
      throw new Error(`Unsupported Linux Keychain option: ${key}`);
    }
    const {service = 'default'} = options;
    if (typeof service !== 'string' || !service.length) throw new TypeError('Invalid Keychain service');
    return service;
  }
  const request = (operation, service, username = '', password = '') =>
    invoke('linuxKeychain', {operation, service, username, password});
  const unsupported = async () => { throw new Error('Unsupported Linux Keychain operation'); };
  return {
    async setGenericPasswordForOptions(options, username, password) {
      const service = serviceFor(options);
      if (typeof username !== 'string' || !username || typeof password !== 'string' || !password) {
        throw new TypeError('Expected nonempty Keychain credentials');
      }
      if (!request('set', service, username, password).found) throw new Error('Keychain write failed');
      return {service, storage: 'keychain'};
    },
    async getGenericPasswordForOptions(options) {
      const service = serviceFor(options);
      const result = request('get', service);
      return result.found && {service, storage: 'keychain', username: result.username, password: result.password};
    },
    async hasGenericPasswordForOptions(options) {
      return request('has', serviceFor(options)).found;
    },
    async resetGenericPasswordForOptions(options) {
      return request('reset', serviceFor(options)).found;
    },
    getAllGenericPasswordServices: unsupported,
    getAllInternetCredentialServers: unsupported,
    hasInternetCredentialsForOptions: unsupported,
    setInternetCredentialsForServer: unsupported,
    getInternetCredentialsForServer: unsupported,
    resetInternetCredentialsForOptions: unsupported,
  };
};
