import { digest } from './project.mjs';

const blocked = new Set(['file', 'data', 'javascript', 'blob']);

export function listenScheme(value) {
  if (!/^[a-z][a-z0-9+.-]{0,62}$/i.test(value) || blocked.has(value.toLowerCase())) throw new Error('Invalid link scheme');
  return value.toLowerCase();
}

export const linkTarget = p => digest(JSON.stringify([p.root, p.app, p.entry]));

export function linkEnvironment(p, scheme) {
  return scheme === undefined ? {} : { FB_LINK_TARGET: linkTarget(p), FB_LINK_SCHEME: scheme };
}
