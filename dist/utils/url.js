const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const RELATIVE_URL_PATTERN = /^\/(?:[A-Za-z0-9\-._~!$&'()*+,;=:@%/?#]+)$/;
/**
 * Accepts only http(s) absolute URLs and safe root-relative paths.
 * Rejects protocol-relative URLs, credentials in URLs, control characters,
 * whitespace, backslashes and dangerous schemes such as javascript: or data:.
 */
export const isSafeImageUrl = (value) => {
    if (!value || value.length > 1000 || CONTROL_CHARACTERS.test(value))
        return false;
    if (value.startsWith('/')) {
        return !value.startsWith('//') && !value.includes('\\') && RELATIVE_URL_PATTERN.test(value);
    }
    try {
        const parsed = new URL(value);
        return ((parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            Boolean(parsed.hostname) &&
            !parsed.username &&
            !parsed.password);
    }
    catch {
        return false;
    }
};
