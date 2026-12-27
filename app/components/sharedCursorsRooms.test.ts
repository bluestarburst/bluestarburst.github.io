import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  getRoomId,
  cursorErrorStatus,
  isRoomFullError,
  joinAvailableRoom,
  ROOM_PREFIX,
  type RoomClientLike,
} from './sharedCursorsRooms';

type Room = { id: string };

function mockClient(join: RoomClientLike<Room>['rooms']['join']): RoomClientLike<Room> {
  return { rooms: { join } };
}

describe('cursor capability-room sharding', () => {
  it('renders safe actionable billing labels instead of hiding errors behind a cursor count', () => {
    expect(cursorErrorStatus({ code: 'credit-exhausted' })).toBe('Account credits exhausted');
    expect(cursorErrorStatus({ code: 'app-rate-limited' })).toBe('Cursor app temporarily rate limited');
    expect(cursorErrorStatus({ code: 'room-capacity-exceeded' })).toBe('No available cursor room found');
    expect(cursorErrorStatus(new Error('private credential material'))).toBe('Cursor connection failed');
  });
  it('keeps public cursor addresses private with the SDK relay-only policy', () => {
    const component = readFileSync(
      new URL('./SharedCursors.tsx', import.meta.url),
      'utf8',
    );
    expect(component).toContain('iroh: true');
    expect(component).toContain('webrtc: true');
    expect(component).toContain("privacy: 'relay-only'");
    expect(component).toContain('relay: true');
  });

  it('uses latest-state without taking over peer lifecycle', () => {
    const component = readFileSync(
      new URL('./SharedCursors.tsx', import.meta.url),
      'utf8',
    );
    expect(component).toContain("room.state<CursorPosition>('cursor')");
    expect(component).toContain('cursorState.watch');
    expect(component).toContain('room.onConnection');
    expect(component).not.toContain('room.diagnostics');
    expect(component).not.toContain('.disconnect()');
  });

  it('formats bounded live-room shard IDs', () => {
    expect(getRoomId(0)).toBe(`${ROOM_PREFIX}-0`);
    expect(getRoomId(11)).toBe(`${ROOM_PREFIX}-11`);
    expect(() => getRoomId(-1)).toThrow(/non-negative/);
  });

  it('classifies only explicit room capacity as shard-full', () => {
    expect(isRoomFullError(new Error('room is full'))).toBe(true);
    expect(isRoomFullError({ code: 'room-capacity-exceeded' })).toBe(true);
    expect(isRoomFullError(new Error('budget-exhausted'))).toBe(false);
    expect(isRoomFullError(new Error('HTTP 429'))).toBe(false);
    expect(isRoomFullError(new Error('unauthorized'))).toBe(false);
  });

  it.each([
    'credit-exhausted', 'app-budget-exhausted', 'app-rate-limited',
    'principal-rate-limited', 'edge-rate-limited', 'provider-safety-paused',
    'usage-price-stale', 'relay-budget-exhausted', 'resource-exhausted',
  ])('does not multiply admission requests after %s', async (code) => {
    const error = Object.assign(new Error('room is full'), { code, retryable: false });
    const join = vi.fn(async (_id: string) => { throw error; });
    await expect(joinAvailableRoom(mockClient(join))).rejects.toBe(error);
    expect(join).toHaveBeenCalledTimes(1);
  });

  it('bounds capacity probing without visiting every configured shard', async () => {
    const error = Object.assign(new Error('capacity denied'), { code: 'room-capacity-exceeded' });
    const join = vi.fn(async (_id: string) => { throw error; });
    await expect(joinAvailableRoom(mockClient(join))).rejects.toBe(error);
    expect(join).toHaveBeenCalledTimes(16);
    expect(new Set(join.mock.calls.map(([id]) => id)).size).toBe(16);
  });

  it('joins one session latest-state capability room', async () => {
    const join = vi.fn(async (id: string) => ({ id }));
    const result = await joinAvailableRoom(mockClient(join), {
      prefix: 'cursor',
      shards: 4,
      startShard: 2,
      maxPeers: 16,
    });
    expect(result).toEqual({ roomId: 'cursor-2', room: { id: 'cursor-2' } });
    expect(join).toHaveBeenCalledWith('cursor-2', {
      access: 'capability',
      membership: 'ephemeral',
      identity: 'session',
      payload: 'latest-state',
      maxPeers: 16,
    });
  });

  it('starts at the first shard so contemporaneous visitors share one avenue', async () => {
    const join = vi.fn(async (id: string) => ({ id }));
    const result = await joinAvailableRoom(mockClient(join), { shards: 4 });
    expect(result.roomId).toBe('portfolio-cursors-0');
    expect(join).toHaveBeenCalledTimes(1);
    expect(join).toHaveBeenCalledWith('portfolio-cursors-0', expect.objectContaining({ maxPeers: 8 }));
  });

  it.each([{ shards: 513 }, { shards: 0 }, { startShard: -1 }, { startShard: 512 }, { startShard: 1.5 }])(
    'rejects invalid placement bounds before contacting OpenRTC: %j', async (options) => {
      const join = vi.fn(async (id: string) => ({ id }));
      await expect(joinAvailableRoom(mockClient(join), options)).rejects.toThrow();
      expect(join).not.toHaveBeenCalled();
    },
  );

  it('walks to the next shard after a bounded capacity denial', async () => {
    const join = vi.fn()
      .mockRejectedValueOnce(new Error('room is full'))
      .mockResolvedValueOnce({ id: 'cursor-0' });
    const result = await joinAvailableRoom(mockClient(join), {
      prefix: 'cursor',
      shards: 3,
      startShard: 2,
    });
    expect(result.roomId).toBe('cursor-0');
    expect(join).toHaveBeenCalledTimes(2);
  });

  it('fails immediately on trust errors and after all shards are full', async () => {
    const denied = vi.fn(async () => { throw new Error('unauthorized'); });
    await expect(joinAvailableRoom(mockClient(denied), { shards: 4, startShard: 0 }))
      .rejects.toThrow('unauthorized');
    expect(denied).toHaveBeenCalledTimes(1);

    const full = vi.fn(async () => { throw new Error('room is full'); });
    await expect(joinAvailableRoom(mockClient(full), { shards: 3, startShard: 0 }))
      .rejects.toThrow('room is full');
    expect(full).toHaveBeenCalledTimes(3);
  });
});
