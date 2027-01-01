import { HttpStatus, safeError } from '@common';
import { getGlobals } from '@settings';

export async function fallback(request: Request): Promise<Response> {
    const { url, method, headers, body } = request;
    const { fallback } = getGlobals();

    if (!fallback) return new Response('Not Found', { status: HttpStatus.NOT_FOUND });

    const newURL = new URL(url);
    newURL.hostname = fallback;
    newURL.protocol = 'https:';
    // The fallback site is somebody else's domain, so nothing that identifies this panel may travel
    // with the request. The incoming Cookie header in particular would hand the panel session token
    // to that third party.
    const forwarded = new Headers(headers);
    forwarded.delete('cookie');
    forwarded.delete('authorization');
    forwarded.delete('host');
    // The panel path must not show up either: a real visitor of the fallback site never carries it.
    forwarded.delete('referer');
    forwarded.delete('origin');

    try {
        return await fetch(new Request(newURL.toString(), {
            method,
            headers: forwarded,
            body,
            redirect: 'manual'
        }));
    } catch (error) {
        // An unreachable Fallback domain has to behave like no fallback at all. Rendering the error
        // page on every unknown path is both a broken front page and a fingerprint of the panel.
        console.warn(`Fallback to ${fallback} failed: ${safeError(error)}`);
        return new Response('Not Found', { status: HttpStatus.NOT_FOUND });
    }
}