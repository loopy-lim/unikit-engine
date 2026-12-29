export function mobileBytes(g) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const encoder = g.TextEncoder && new g.TextEncoder();
  const decode64 = text => {
    const end = text.indexOf('=');
    const n = end === -1 ? text.length : end;
    if (text.length % 4 || n % 4 === 1 || text.length - n > 2 || !/^={0,2}$/.test(text.slice(n))) throw new Error('Invalid base64');
    const data = new Bytes(Math.floor(n * 6 / 8));
    let value = 0, bits = 0, at = 0;
    for (let i = 0; i < n; i++) {
      const digit = alphabet.indexOf(text[i]);
      if (digit < 0) throw new Error('Invalid base64');
      value = (value << 6) | digit;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        data[at++] = value >> bits;
      }
    }
    if (value & ((1 << bits) - 1)) throw new Error('Invalid base64');
    return data;
  };
  class Bytes extends Uint8Array {
    static from(input, encoding) {
      if (typeof input !== 'string') return new Bytes(input);
      if (encoding === 'base64') return decode64(input);
      if (encoder) return new Bytes(encoder.encode(input).buffer);
      return decode64(g.__unikitEncode(input));
    }
    static byteLength(value) {
      if (value.length > 8 * 1024 * 1024) return value.length;
      if (encoder) return encoder.encode(value).length;
      return g.__unikitByteLength(value);
    }
    static concat(chunks, length) {
      const result = new Bytes(length);
      let offset = 0;
      for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.length;
      }
      return result;
    }
    toString(encoding) {
      if (encoding !== 'base64') throw new Error('Expected base64');
      const parts = [];
      let part = '';
      for (let i = 0; i < this.length; i += 3) {
        const triplet = this[i] << 16 | this[i + 1] << 8 | this[i + 2];
        part += alphabet[triplet >>> 18] + alphabet[(triplet >>> 12) & 63] +
          (i + 1 < this.length ? alphabet[(triplet >>> 6) & 63] : '=') + (i + 2 < this.length ? alphabet[triplet & 63] : '=');
        if (part.length >= 16384) { parts.push(part); part = ''; }
      }
      return parts.join('') + part;
    }
  }
  const Decoder = g.TextDecoder ?? class {
    constructor(encoding) {
      if (!/^utf-?8$/i.test(encoding)) throw new Error('Unsupported encoding');
    }
    decode(data) { return g.__unikitDecode(data.toString('base64')); }
  };
  return {Buffer: Bytes, TextDecoder: Decoder, randomUUID: g.__unikitUUID ?? g.crypto.randomUUID.bind(g.crypto)};
}
