import * as path from 'path';
import * as fsp from 'fs/promises';
import type { SequenceRecord } from '@ezplayer/ezplayer-core';

/** Show-relative folder that cloud-synced sequence files (fseq, audio, thumb) land in,
 *  so they don't clutter the show folder root next to the user's own files. */
export const CLOUD_SEQUENCES_SUBDIR = path.join('Sequences', 'cloud');

export function cloudSequencesDir(showFolder: string): string {
    return path.join(showFolder, CLOUD_SEQUENCES_SUBDIR);
}

/** Song tag that marks sequences installed by the cloud sync. */
export const CLOUD_TAG = 'Cloud';

/** Tag a cloud song with CLOUD_TAG the first time it is built. Only a record whose
 *  tags were never set gets it, so a user who removes the tag (leaving `[]`) keeps
 *  it removed. */
export function withCloudTag(rec: SequenceRecord): SequenceRecord {
    if (rec.settings?.tags) return rec;
    return { ...rec, settings: { ...(rec.settings ?? {}), tags: [CLOUD_TAG] } };
}

const CLOUD_KINDS = ['fseq', 'audio', 'thumb'] as const;

export interface CloudMoveResult {
    /** Records whose `files` changed; the caller persists the sequence list. */
    changed: number;
    /** old absolute path -> new absolute path, for updating the GC ledger. */
    moved: Map<string, string>;
}

/** Move files from older builds, which installed cloud content in the show folder
 *  root, into the cloud subfolder and repoint their records (mutated in place).
 *
 *  Only a file that a cloud ref claims for its kind AND that the cloud-install
 *  ledger tracks is moved: the ledger lists exactly what the cloud sync wrote, so a
 *  record the user pointed at a file of their own is left alone. Superseded files
 *  waiting for GC aren't referenced by any record and stay put for the sweep.
 *
 *  Best-effort per file: a failure (file open on Windows, name already taken)
 *  leaves that file where it is and the record pointing at it. */
export async function moveRootCloudFiles(
    showFolder: string,
    sequences: SequenceRecord[],
    ledgerPaths: ReadonlySet<string>,
    log: (msg: string) => void = () => {},
): Promise<CloudMoveResult> {
    const root = path.resolve(showFolder);
    const destDir = cloudSequencesDir(root);
    const moved = new Map<string, string>();
    let changed = 0;

    for (const rec of sequences) {
        let recChanged = false;
        for (const kind of CLOUD_KINDS) {
            const p = rec.files?.[kind];
            if (!p || !rec.cloud?.[kind]) continue;
            const src = path.resolve(root, p);
            if (path.dirname(src) !== root) continue;

            let dest = moved.get(src);
            if (!dest) {
                if (!ledgerPaths.has(src)) continue;
                dest = path.join(destDir, path.basename(src));
                try {
                    await fsp.mkdir(destDir, { recursive: true });
                    if (await exists(dest)) {
                        log(`skip ${path.basename(src)}: already exists in ${CLOUD_SEQUENCES_SUBDIR}`);
                        continue;
                    }
                    await moveFile(src, dest);
                } catch (e) {
                    const code = (e as { code?: string })?.code;
                    if (code !== 'ENOENT') log(`could not move ${path.basename(src)}: ${(e as Error).message}`);
                    continue;
                }
                moved.set(src, dest);
            }
            rec.files![kind] = dest;
            recChanged = true;
        }
        if (recChanged) changed += 1;
    }
    return { changed, moved };
}

async function exists(p: string): Promise<boolean> {
    try {
        await fsp.access(p);
        return true;
    } catch {
        return false;
    }
}

async function moveFile(src: string, dest: string): Promise<void> {
    try {
        await fsp.rename(src, dest);
    } catch (e) {
        if ((e as { code?: string })?.code !== 'EXDEV') throw e;
        await fsp.copyFile(src, dest);
        await fsp.unlink(src);
    }
}
