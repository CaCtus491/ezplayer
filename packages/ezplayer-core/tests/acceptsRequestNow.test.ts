import { describe, it, expect } from 'vitest';

import { PlaylistRecord, ScheduledPlaylist, SequenceRecord } from '../src/types/DataTypes';
import { PlayerRunState } from '../src/util/schedulecomp';

// Whether a request queued now would start straight away. A schedule that lets
// others cut in (preferHardCutIn, e.g. an idle loop) is cut for a request
// mid-song; any other waits for the song to end.

const seq = (n: number): SequenceRecord => ({
    id: `${n}`,
    instanceId: `${n}`,
    work: { length: 100, artist: '', title: `Song ${n}` },
    files: { fseq: `f${n}` },
});
const songs = [1, 2, 9].map(seq);
const idlePl: PlaylistRecord = {
    id: 'idle',
    title: 'idle',
    createdAt: 0,
    tags: [],
    items: [
        { id: '1', sequence: 1 },
        { id: '2', sequence: 2 },
    ],
};
const sched = (preferHardCutIn: boolean): ScheduledPlaylist => ({
    id: 'idleSched',
    title: 'Idle',
    playlistTitle: 'idle',
    playlistId: 'idle',
    date: 0,
    fromTime: '18:00',
    toTime: '19:00',
    duration: 0,
    loop: true,
    preferHardCutIn,
});

function setUp(preferHardCutIn: boolean) {
    const bdate = new Date(0);
    bdate.setHours(0, 0, 0);
    const bt = bdate.getTime();
    const h = bt + 18 * 3600 * 1000;
    const plr = new PlayerRunState(bt);
    const errs: string[] = [];
    plr.setUpSequences(songs, [idlePl], [sched(preferHardCutIn)], errs);
    expect(errs).toEqual([]);
    return { plr, h };
}

/** When song 9 (the request) starts, after queueing it 30s into the first song. */
function requestStart(plr: PlayerRunState, h: number): number | undefined {
    plr.readOutScheduleUntil(h + 30_000, 100);
    plr.addInteractiveCommand({ immediate: false, startTime: h + 30_000, seqId: '9', requestId: 'r' });
    const log = plr.readOutScheduleUntil(h + 300_000, 100);
    return log.find((e) => e.eventType === 'Sequence Started' && e.sequenceId === '9')?.eventTime;
}

describe('acceptsRequestNow', () => {
    it('is true when nothing is on', () => {
        const { plr, h } = setUp(false);
        plr.readOutScheduleUntil(h - 60_000, 100);
        expect(plr.acceptsRequestNow).toBe(true);
    });

    it('is true mid-song for a schedule that lets others cut in, and the request starts at once', () => {
        const { plr, h } = setUp(true);
        plr.readOutScheduleUntil(h + 30_000, 100);
        expect(plr.acceptsRequestNow).toBe(true);
        expect(requestStart(setUp(true).plr, h)).toBe(h + 30_000);
    });

    it('is false mid-song for an ordinary schedule, where the request waits for the song end', () => {
        const { plr, h } = setUp(false);
        plr.readOutScheduleUntil(h + 30_000, 100);
        expect(plr.acceptsRequestNow).toBe(false);
        expect(requestStart(setUp(false).plr, h)).toBe(h + 100_000);
    });
});
