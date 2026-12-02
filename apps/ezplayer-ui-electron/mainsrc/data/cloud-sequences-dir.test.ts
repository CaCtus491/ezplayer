import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SequenceRecord } from '@ezplayer/ezplayer-core';
import { CLOUD_SEQUENCES_SUBDIR, CLOUD_TAG, moveRootCloudFiles, withCloudTag } from './cloud-sequences-dir.js';

let show: string;
const dest = () => path.join(show, CLOUD_SEQUENCES_SUBDIR);

async function touch(rel: string, body = 'x'): Promise<string> {
    const p = path.join(show, rel);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, body);
    return p;
}

function rec(id: string, files: SequenceRecord['files'], cloud = true): SequenceRecord {
    return {
        instanceId: id,
        id,
        work: { title: id, artist: '', length: 1 },
        files,
        ...(cloud
            ? {
                  cloud: {
                      fseq: { file_id: 'f', file_time: 1 },
                      audio: { file_id: 'a', file_time: 1 },
                      thumb: { file_id: 't', file_time: 0 },
                  },
              }
            : {}),
    } as SequenceRecord;
}

beforeEach(async () => {
    show = await fs.mkdtemp(path.join(os.tmpdir(), 'ezp-cloudmove-'));
});
afterEach(async () => {
    await fs.rm(show, { recursive: true, force: true });
});

describe('moveRootCloudFiles', () => {
    it('moves ledger-tracked cloud files from the root and repoints the record', async () => {
        const fseq = await touch('Song__v1__1.fseq');
        const audio = await touch('Song__v1__1.mp3');
        const thumb = await touch('Song__v1.png');
        const seqs = [rec('s1', { fseq, audio, thumb })];

        const r = await moveRootCloudFiles(show, seqs, new Set([fseq, audio, thumb]));

        expect(r.changed).toBe(1);
        expect(r.moved.size).toBe(3);
        for (const [kind, name] of [
            ['fseq', 'Song__v1__1.fseq'],
            ['audio', 'Song__v1__1.mp3'],
            ['thumb', 'Song__v1.png'],
        ] as const) {
            expect(seqs[0].files![kind]).toBe(path.join(dest(), name));
            expect(existsSync(path.join(dest(), name))).toBe(true);
            expect(existsSync(path.join(show, name))).toBe(false);
        }
    });

    it('resolves show-relative record paths', async () => {
        const fseq = await touch('Song__v1__1.fseq');
        const seqs = [rec('s1', { fseq: 'Song__v1__1.fseq' })];
        await moveRootCloudFiles(show, seqs, new Set([fseq]));
        expect(seqs[0].files!.fseq).toBe(path.join(dest(), 'Song__v1__1.fseq'));
    });

    it('leaves files the ledger does not track (user files)', async () => {
        const fseq = await touch('Mine.fseq');
        const seqs = [rec('s1', { fseq })];
        const r = await moveRootCloudFiles(show, seqs, new Set());
        expect(r.moved.size).toBe(0);
        expect(seqs[0].files!.fseq).toBe(fseq);
        expect(existsSync(fseq)).toBe(true);
    });

    it('leaves records without a cloud ref', async () => {
        const fseq = await touch('Local.fseq');
        const seqs = [rec('s1', { fseq }, false)];
        const r = await moveRootCloudFiles(show, seqs, new Set([fseq]));
        expect(r.moved.size).toBe(0);
        expect(existsSync(fseq)).toBe(true);
    });

    it('leaves files already in a subfolder', async () => {
        const fseq = await touch('Sequences/Other__1.fseq');
        const seqs = [rec('s1', { fseq })];
        const r = await moveRootCloudFiles(show, seqs, new Set([fseq]));
        expect(r.moved.size).toBe(0);
        expect(seqs[0].files!.fseq).toBe(fseq);
    });

    it('does not overwrite a file already in the destination', async () => {
        const fseq = await touch('Song__v1__1.fseq', 'root');
        await touch(path.join(CLOUD_SEQUENCES_SUBDIR, 'Song__v1__1.fseq'), 'existing');
        const seqs = [rec('s1', { fseq })];
        const r = await moveRootCloudFiles(show, seqs, new Set([fseq]));
        expect(r.moved.size).toBe(0);
        expect(seqs[0].files!.fseq).toBe(fseq);
        expect(await fs.readFile(path.join(dest(), 'Song__v1__1.fseq'), 'utf-8')).toBe('existing');
    });

    it('repoints every record sharing a moved file', async () => {
        const fseq = await touch('Song__v1__1.fseq');
        const seqs = [rec('s1', { fseq }), rec('s2', { fseq })];
        const r = await moveRootCloudFiles(show, seqs, new Set([fseq]));
        expect(r.changed).toBe(2);
        expect(seqs[1].files!.fseq).toBe(path.join(dest(), 'Song__v1__1.fseq'));
    });

    it('skips a missing file without failing', async () => {
        const fseq = path.join(show, 'Gone__1.fseq');
        const seqs = [rec('s1', { fseq })];
        const r = await moveRootCloudFiles(show, seqs, new Set([fseq]));
        expect(r.moved.size).toBe(0);
        expect(seqs[0].files!.fseq).toBe(fseq);
    });
});

describe('withCloudTag', () => {
    it('tags a record whose tags were never set, keeping other settings', () => {
        const r = withCloudTag({ ...rec('s1', {}), settings: { volume_adj: 3 } });
        expect(r.settings).toEqual({ volume_adj: 3, tags: [CLOUD_TAG] });
        expect(withCloudTag(rec('s2', {})).settings?.tags).toEqual([CLOUD_TAG]);
    });

    it('leaves existing tags alone, including an empty list the user cleared', () => {
        const cleared = { ...rec('s1', {}), settings: { tags: [] } };
        expect(withCloudTag(cleared)).toBe(cleared);
        const mine = { ...rec('s2', {}), settings: { tags: ['Show Control'] } };
        expect(withCloudTag(mine).settings?.tags).toEqual(['Show Control']);
    });
});
