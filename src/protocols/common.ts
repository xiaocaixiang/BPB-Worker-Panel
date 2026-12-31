import { connect } from 'cloudflare:sockets';
import { convertIPv4ToNAT64IPv6, isIPv4, parseHostPort, resolveDNS } from '@utils';
import { safeError } from '@common';
import { getGlobals } from '@settings';

export const WS_READY_STATE_OPEN = 1;
const WS_READY_STATE_CLOSING = 2;

export async function handleTCPOutBound(
    remoteSocket: { value: Socket | null },
    addressRemote: string,
    portRemote: number,
    rawClientData: ArrayBuffer | undefined,
    webSocket: WebSocket,
    VLResponseHeader: Uint8Array<ArrayBuffer> | null,
    log: Function
) {
    async function connectAndWrite(address: string, port: number): Promise<Socket> {
        // if (/^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?).){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/.test(address)) address = `${atob('d3d3Lg==')}${address}${atob('LnNzbGlwLmlv')}`;
        const tcpSocket = connect({
            hostname: address,
            port: port,
        });

        remoteSocket.value = tcpSocket;
        log(`connected to ${address}:${port}`);
        const writer = tcpSocket.writable.getWriter();
        await writer.write(rawClientData);
        writer.releaseLock();
        return tcpSocket;
    }

    async function retry() {
        const { proxyIpMode, proxyIPs, prefixes } = getGlobals();
        const getRandomValue = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];

        if (proxyIpMode === 'proxyip') {
            const proxyIpList = proxyIPs ?? [];
            if (!proxyIpList.length) {
                log('Proxy IP mode is enabled, but no Proxy IP is configured');
                webSocket.close(1011, 'Retry connection failed: No Proxy IP configured');
                return;
            }

            log(`direct connection failed, trying to use Proxy IP for ${addressRemote}`);
            const proxyIP = getRandomValue(proxyIpList);
            const { host, port } = parseHostPort(proxyIP, true);
            addressRemote = host || addressRemote;
            portRemote = port || portRemote;
        } else if (proxyIpMode === 'prefix') {
            const prefixList = prefixes ?? [];
            if (!prefixList.length) {
                log('NAT64 mode is enabled, but no valid prefix is configured');
                webSocket.close(1011, 'Retry connection failed: No NAT64 prefix configured');
                return;
            }

            log(`direct connection failed, trying to generate dynamic prefix for ${addressRemote}`);
            const prefix = getRandomValue(prefixList);
            const dynamicProxyIP = await getDynamicProxyIP(addressRemote, prefix, log);

            if (dynamicProxyIP) {
                addressRemote = dynamicProxyIP;
            } else {
                webSocket.close(1011, 'Retry connection failed: NAT64 Prefix Error');
                return;
            }
        }

        try {
            const tcpSocket = await connectAndWrite(addressRemote, portRemote);
            tcpSocket.closed
                .catch(error => console.log('retry TCP socket closed error', error))
                .finally(() => safeCloseWebSocket(webSocket));

            remoteSocketToWS(tcpSocket, webSocket, VLResponseHeader, null, log);
        } catch (error) {
            console.error('Retry connection failed:', error);
            webSocket.close(1011, `Retry connection failed: ${safeError(error)}`);
        }
    }

    try {
        const tcpSocket = await connectAndWrite(addressRemote, portRemote);
        remoteSocketToWS(tcpSocket, webSocket, VLResponseHeader, retry, log);
    } catch (error) {
        console.error(`Connection failed: ${error}`);
        webSocket.close(1011, `Connection failed: ${safeError(error)}`);
    }
}

async function remoteSocketToWS(
    remoteSocket: Socket,
    webSocket: WebSocket,
    VLResponseHeader: Uint8Array<ArrayBuffer> | null,
    retry: Function | null,
    log: Function
) {
    let vlHeader = VLResponseHeader;
    let hasIncomingData = false;

    const writableStream = new WritableStream({
        start() { },
        async write(chunk, controller) {
            hasIncomingData = true;
            if (webSocket.readyState !== WS_READY_STATE_OPEN) {
                controller.error('webSocket.readyState is not open, maybe close');
            }

            if (vlHeader) {
                webSocket.send(await new Blob([vlHeader, chunk]).arrayBuffer());
                vlHeader = null;
            } else {
                webSocket.send(chunk);
            }
        },
        close() {
            log(`remoteConnection.readable is close with hasIncomingData is ${hasIncomingData}`);
        },
        abort(reason) {
            console.error(`remoteConnection.readable abort`, reason);
            safeCloseTcpSocket(remoteSocket);
        }
    });

    try {
        await remoteSocket.readable.pipeTo(writableStream);
    } catch (error) {
        console.error('VLRemoteSocketToWS has exception.', error);
        safeCloseTcpSocket(remoteSocket);
        safeCloseWebSocket(webSocket);
    }

    if (hasIncomingData === false && retry) {
        log(`retry`);
        retry();
    }
}

export function makeReadableWebSocketStream(webSocketServer: WebSocket, earlyDataHeader: string, log: Function) {
    let readableStreamCancel = false;
    const stream = new ReadableStream({
        start(controller) {
            webSocketServer.addEventListener('message', (event) => {
                if (readableStreamCancel) return;
                controller.enqueue(event.data);
            });

            webSocketServer.addEventListener('close', () => {
                safeCloseWebSocket(webSocketServer);
                if (readableStreamCancel) return;
                controller.close();
            });

            webSocketServer.addEventListener('error', (err) => {
                log('webSocketServer has error');
                controller.error(err);
            });

            const { earlyData, error } = base64ToArrayBuffer(earlyDataHeader);

            if (error) {
                controller.error(error);
            } else if (earlyData) {
                controller.enqueue(earlyData);
            }
        },
        pull(_controller) { },
        cancel(reason) {
            if (readableStreamCancel) return;
            log(`ReadableStream was canceled, due to ${reason}`);
            readableStreamCancel = true;
            safeCloseWebSocket(webSocketServer);
        }
    });

    return stream;
}

function base64ToArrayBuffer(base64Str: string) {
    if (!base64Str) {
        return { earlyData: null, error: null };
    }

    try {
        // go use modified Base64 for URL rfc4648 which js atob not support
        base64Str = base64Str.replace(/-/g, '+').replace(/_/g, '/');
        const decode = atob(base64Str);
        const arryBuffer = Uint8Array.from(decode, (c) => c.charCodeAt(0));
        return { earlyData: arryBuffer.buffer, error: null };
    } catch (error) {
        return { earlyData: null, error };
    }
}

export function safeCloseTcpSocket(socket: Socket | null) {
    if (socket) {
        try {
            socket.close();
        } catch (error) {
            console.error('Failed to close TCP socket:', error);
        }
    }
}

export function safeCloseWebSocket(socket: WebSocket) {
    try {
        if (socket.readyState === WS_READY_STATE_OPEN || socket.readyState === WS_READY_STATE_CLOSING) {
            socket.close();
        }
    } catch (error) {
        console.error('safeCloseWebSocket error', error);
    }
}

// Never throws: a DNS failure must close the WebSocket, not reject retry() outside its try block.
async function getDynamicProxyIP(address: string, prefix: string, log: Function): Promise<string | undefined> {
    let finalAddress = address;

    if (!isIPv4(address)) {
        try {
            const { ipv4 } = await resolveDNS(address, true);
            if (!ipv4.length) {
                log(`Unable to find an IPv4 record for ${address}`);
                return undefined;
            }

            finalAddress = ipv4[0];
        } catch (error) {
            log(`DNS lookup failed for ${address}: ${safeError(error)}`);
            return undefined;
        }
    }

    const converted = convertIPv4ToNAT64IPv6(finalAddress, prefix);
    if (!converted) log(`Invalid NAT64 prefix: ${prefix}`);

    return converted;
}

