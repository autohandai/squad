/** Names whose contents are secrets by nature: listed in a review, never shown (ADR-0359). */
const PRIVATE = /^(\.env(\..+)?|\.envrc|\.npmrc|\.netrc|credentials(\..+)?|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|keystore))$/i;
export const isPrivateFile = (path) => PRIVATE.test(String(path).split('/').at(-1));
