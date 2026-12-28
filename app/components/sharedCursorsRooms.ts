/**
 * Pure live-room sharding for the public cursor demo. Joining a shard never creates durable membership or an Auth user.
 */

export const ROOM_PREFIX = 'portfolio-cursors';
// 4,096 available slots leave placement headroom for the 2,000-participant
// acceptance burst. Unused shard names do not open an avenue.
export const ROOM_SHARDS = 512;
export const MAX_ROOM_PROBES = 16;

export function cursorErrorStatus(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'turnstile-required':
    case 'turnstile-rejected':
    case 'turnstile-unavailable': return 'Cursor verification unavailable';
    case 'credit-exhausted': return 'Account credits exhausted';
    case 'app-budget-exhausted': return 'Cursor app budget exhausted';
    case 'app-rate-limited': return 'Cursor app temporarily rate limited';
    case 'principal-rate-limited': return 'Your cursor session is temporarily rate limited';
    case 'edge-rate-limited': return 'Network temporarily rate limited';
    case 'provider-safety-paused': return 'Cursor service temporarily paused';
    case 'usage-price-stale': return 'Please reload to update cursor pricing';
    case 'relay-budget-exhausted': return 'Cursor relay budget exhausted';
    case 'room-capacity-exceeded': return 'No available cursor room found';
    default: return 'Cursor connection failed';
  }
}

export interface RoomClientLike<S> {
  rooms: {
    join(
      id: string,
      options: {
        access: 'capability';
        membership: 'ephemeral';
        identity: 'session';
        payload: 'latest-state';
        maxPeers: number;
      },
    ): Promise<S>;
  };
}

export function getRoomId(shard: number, prefix: string = ROOM_PREFIX): string {
  if (!Number.isInteger(shard) || shard < 0) throw new Error('Room shard must be a non-negative integer.');
  return `${prefix}-${shard}`;
}

export function isRoomFullError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error) {
    return error.code === 'room-capacity-exceeded';
  }
  const message = error instanceof Error ? error.message : String(error);
  return /^(?:\[OpenRTC\] )?(?:room is full|room-capacity-exceeded)[.!]?$/i.test(message);
}

/**
 * Prefer one shared room, then spread overflow without scanning the whole pool.
 * The server remains authoritative for capacity and budget admission.
 */
export async function joinAvailableRoom<S>(
  client: RoomClientLike<S>,
  options: {
    shards?: number;
    prefix?: string;
    startShard?: number;
    maxPeers?: number;
  } = {},
): Promise<{ roomId: string; room: S }> {
  const shards = options.shards ?? ROOM_SHARDS;
  // Ordinary visitors meet in shard zero. Only an authoritative capacity denial
  // enables overflow; randomizing the initial attempt would isolate light traffic.
  const startShard = options.startShard ?? 0;
  // Public rooms admit eight peers by default. More than eight is an
  // operator-reviewed capability, so the public cursor demo scales through
  // bounded shards instead of silently requesting advanced fan-out.
  const maxPeers = options.maxPeers ?? 8;
  if (!Number.isInteger(shards) || shards < 1 || shards > ROOM_SHARDS) throw new Error(`Cursor shards must be between 1 and ${ROOM_SHARDS}.`);
  if (!Number.isInteger(startShard) || startShard < 0 || startShard >= shards) throw new Error('Starting cursor shard is out of range.');

  let lastError: unknown = null;
  let overflowOffset = 1;
  for (let attempt = 0; attempt < Math.min(shards, MAX_ROOM_PROBES); attempt += 1) {
    // Permute the other shards without repetition. Explicit starting points keep
    // their deterministic order for callers; the shipping default spreads load.
    if (attempt === 1 && options.startShard === undefined) {
      overflowOffset = 1 + Math.floor(Math.random() * (shards - 1));
    }
    const offset = attempt === 0 ? 0 : 1 + (overflowOffset + attempt - 2) % (shards - 1);
    const shard = (startShard + offset) % shards;
    const roomId = getRoomId(shard, options.prefix);
    try {
      const room = await client.rooms.join(roomId, {
        access: 'capability',
        membership: 'ephemeral',
        identity: 'session',
        payload: 'latest-state',
        maxPeers,
      });
      return { roomId, room };
    } catch (error) {
      lastError = error;
      if (!isRoomFullError(error)) throw error;
    }
  }

  throw lastError ?? new Error('No available shared cursor room found.');
}
