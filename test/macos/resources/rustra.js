const bridge = globalThis.__unikitNative;
const answer = bridge.invokeTyped('addNumbers', {a: 35, b: 7});
if (answer.value !== 42) throw new Error('Unexpected Rustra response');
console.log('RUSTRA_HERMES_ADD_OK');
require('./index');
