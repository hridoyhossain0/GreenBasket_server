const LIMIT = 20; // 20 requests per hour per user
const WINDOW_MS = 60 * 60 * 1000; // 1 hour
const userRequestTimestamps = new Map();
export const checkRateLimit = (userId) => {
    const now = Date.now();
    const timestamps = userRequestTimestamps.get(userId) || [];
    // Remove timestamps outside the window
    const validTimestamps = timestamps.filter((ts) => now - ts < WINDOW_MS);
    if (validTimestamps.length >= LIMIT) {
        return { allowed: false, remaining: 0 };
    }
    validTimestamps.push(now);
    userRequestTimestamps.set(userId, validTimestamps);
    return { allowed: true, remaining: LIMIT - validTimestamps.length };
};
export const resetRateLimit = (userId) => {
    userRequestTimestamps.delete(userId);
};
