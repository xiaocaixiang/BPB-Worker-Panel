import { decompressGzipBase64, safeError } from '@common';

export async function renderError(error: any): Promise<Response> {
    const str = await decompressGzipBase64(ERROR_HTML_CONTENT);
    // Both replacements have to be functions. As strings, String.replace expands the "$&",
    // "$'" and "$`" patterns inside the replacement, and an error message is free to contain
    // them - the Cloudflare API messages this panel shows are built from URLs and tokens.
    const html = str
        .replace('__ERROR_MESSAGE__', () => safeError(error))
        .replaceAll('__ICON__', () => ICON_CONTENT);

    return new Response(html, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
}