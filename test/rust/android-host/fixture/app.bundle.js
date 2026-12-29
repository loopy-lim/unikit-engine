// Runs once in the worker global scope through __unikitLoadApp(); proves global evaluation.
globalThis.fixtureLoaded = (globalThis.fixtureLoaded || 0) + 1;
globalThis.__unikitLog('fixture bundle evaluated in ' + (typeof window === 'undefined' ? 'worker' : 'window')
  + ' document=' + (typeof document === 'undefined' ? 'absent' : 'present'));
