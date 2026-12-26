import type { Redis } from 'ioredis';

import type { WindowCount } from './throttling.types.js';

// Atomic: the first hit starts the window, later ones only count. Concurrent
// requests of several app instances share the counter.
const HIT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return { hits, redis.call('PTTL', KEYS[1]) }
`;

/**
 * Counts one hit in a fixed window of `ttlMs` that starts with the first hit.
 * A fixed window lets a burst of up to twice the limit through around its
 * end; that is accepted for these limits, and a sliding log would need a
 * Redis entry per request.
 */
export async function hitWindow(redis: Redis, key: string, ttlMs: number): Promise<WindowCount> {
  const [hits, pttl] = (await redis.eval(HIT_SCRIPT, 1, key, ttlMs)) as [number, number];
  return { hits, msToReset: Math.max(pttl, 0) };
}

/** The window's count without counting a hit. */
export async function peekWindow(redis: Redis, key: string): Promise<WindowCount> {
  const [count, pttl] = await Promise.all([redis.get(key), redis.pttl(key)]);
  return { hits: Number(count ?? 0), msToReset: Math.max(pttl, 0) };
}
