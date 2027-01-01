// Stub for tests/tunnel.mjs only. It records every connect() the tunnel code performs and returns
// a socket whose readable side closes without data, which is exactly the condition that makes the
// panel retry the connection through a Proxy IP or a NAT64 prefix.
export const record = { connects: [], closed: [], logs: [] };
globalThis.__tunnelRecord = record;

class FakeTCPSocket {
    constructor(address) {
        this.address = address;
        this.written = [];
        this.closed = new Promise(() => {});
        this.writable = new WritableStream({
            write: (chunk) => { this.written.push(chunk.byteLength ?? chunk.length ?? 0); }
        });
        this.readable = new ReadableStream({
            start(controller) { controller.close(); }
        });
    }

    async close() {}
}

export function connect(options) {
    const socket = new FakeTCPSocket(options);
    record.connects.push({ hostname: options.hostname, port: options.port, socket });
    return socket;
}

class FakeWebSocket {
    constructor(side) {
        this.side = side;
        this.readyState = 3;
        this.binaryType = '';
        this.sent = [];
        this.listeners = {};
    }

    accept() { this.readyState = 1; }
    send(data) { this.sent.push(data); }

    close(code, reason) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        record.closed.push({ side: this.side, code, reason });
        this.dispatch('close');
    }

    addEventListener(type, callback) {
        (this.listeners[type] ??= []).push(callback);
    }

    dispatch(type, event) {
        for (const callback of this.listeners[type] ?? []) callback(event ?? {});
    }
}

export class FakeWebSocketPair {
    constructor() {
        const client = new FakeWebSocket('client');
        const server = new FakeWebSocket('server');
        client.readyState = 1;
        this[0] = client;
        this[1] = server;
        record.serverSocket = server;
    }
}

globalThis.WebSocketPair = FakeWebSocketPair;
export default { connect, WebSocketPair: FakeWebSocketPair };