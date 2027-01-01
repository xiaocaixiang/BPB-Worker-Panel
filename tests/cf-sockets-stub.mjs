// The Workers socket API does not exist in Node, so the test bundle swaps it for a stub.
// Only the ProxyIP / tunnel code touches it, and those paths are asserted to fail cleanly.
export function connect() {
    throw new Error('cloudflare:sockets is unavailable outside the Workers runtime');
}

export default { connect };
