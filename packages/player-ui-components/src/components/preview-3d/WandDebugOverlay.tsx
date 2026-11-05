/**
 * WandDebugOverlay — a plain-text readout of the wand pose pipeline.
 *
 * The beam is easy to lose: it can be absent because no pose arrived, because
 * the component never mounted, because the pose went stale, or because it's
 * being drawn perfectly well somewhere off-screen. On the canvas all four look
 * the same. This prints the state of each hop so the failing one is obvious.
 *
 * Polled rather than subscribed, at a rate a human can read. The counters it
 * reads are written at frame rate and deliberately live outside React (see
 * `wandDebug`), so polling is what keeps this overlay from dragging the
 * preview back into a re-render per pose.
 */

import React, { useEffect, useState } from 'react';
import { wandDebug, wandPoseFeed } from '../../services/wandPoseFeed';

const POLL_MS = 200;

function fmt(n: number | null | undefined, digits = 1): string {
    return n === null || n === undefined ? '--' : n.toFixed(digits);
}

function fmtVec(v: { x: number; y: number; z: number } | null, digits = 1): string {
    return v ? `${v.x.toFixed(digits)}, ${v.y.toFixed(digits)}, ${v.z.toFixed(digits)}` : '--';
}

/**
 * True when the URL asks for the wand diagnostic, e.g. `?wandDebug=1`.
 *
 * Matches anywhere in the href rather than parsing `location.search`, because
 * the preview is reached through a hash route and the flag is as likely to
 * land after the `#` as before it. A URL flag means the overlay can be turned
 * on against an already-deployed build, which is the whole point — the times
 * you want it are exactly the times you can't rebuild.
 */
export function wandDebugEnabledFromUrl(): boolean {
    if (typeof window === 'undefined') return false;
    return /[?&#].*wandDebug(=(1|true))?\b/i.test(window.location.href);
}

export interface WandDebugOverlayProps {
    /** Hidden unless asked for; this is a diagnostic, not a feature. */
    visible?: boolean;
}

export function WandDebugOverlay({ visible = false }: WandDebugOverlayProps) {
    const [, force] = useState(0);

    useEffect(() => {
        if (!visible) return;
        const id = setInterval(() => force((n) => n + 1), POLL_MS);
        return () => clearInterval(id);
    }, [visible]);

    if (!visible) return null;

    const pose = wandPoseFeed.get();
    const now = Date.now();
    const ageMs = wandDebug.lastReceivedAt === null ? null : now - wandDebug.lastReceivedAt;
    const poseAgeMs = pose ? now - pose.t : null;

    // The one-line diagnosis. Ordered by how far down the pipeline the failure
    // is, so the first thing that's wrong is the thing that gets reported.
    let verdict: string;
    let verdictColor: string;
    if (wandDebug.received === 0) {
        verdict = 'NO POSES REACHING THE BROWSER — check wandserver + WS';
        verdictColor = '#ff6b6b';
    } else if (wandDebug.frames === 0) {
        verdict = 'WandBeam NOT MOUNTED — poses arriving but nothing renders them';
        verdictColor = '#ff6b6b';
    } else if (ageMs !== null && ageMs > 2000) {
        verdict = 'POSES STOPPED — feed has gone quiet';
        verdictColor = '#ffb020';
    } else if (!wandDebug.fresh) {
        verdict = 'POSE STALE — sender clock may be off (check pose age below)';
        verdictColor = '#ffb020';
    } else if (!wandDebug.visible) {
        verdict = 'BEAM HIDDEN — faded out';
        verdictColor = '#ffb020';
    } else if (
        wandDebug.ndc &&
        (Math.abs(wandDebug.ndc.x) > 1 || Math.abs(wandDebug.ndc.y) > 1 || wandDebug.ndc.z > 1)
    ) {
        verdict = 'BEAM OFF-SCREEN — drawing fine, camera is pointed elsewhere';
        verdictColor = '#ffb020';
    } else {
        verdict = 'BEAM ON SCREEN';
        verdictColor = '#5cff9d';
    }

    const rows: Array<[string, string]> = [
        ['poses received', `${wandDebug.received}${ageMs === null ? '' : ` (${fmt(ageMs / 1000, 1)}s ago)`}`],
        ['beam frames', String(wandDebug.frames)],
        ['pose age', poseAgeMs === null ? '--' : `${fmt(poseAgeMs / 1000, 1)}s`],
        ['fresh / visible', `${wandDebug.fresh ? 'yes' : 'no'} / ${wandDebug.visible ? 'yes' : 'no'}`],
        ['opacity', fmt(wandDebug.opacity, 2)],
        ['wand pos', fmtVec(wandDebug.pos, 0)],
        ['dir', pose ? fmtVec(pose.dir, 2) : '--'],
        ['screen (ndc)', fmtVec(wandDebug.ndc, 2)],
        ['scene diag / reach', `${fmt(wandDebug.sceneDiagonal, 0)} / ${fmt(wandDebug.reach, 0)}`],
        ['phase', pose?.phase ?? '--'],
        ['heading acc', pose?.headingAccDeg === undefined ? '--' : `${fmt(pose.headingAccDeg, 1)}deg`],
        ['position', pose?.fake ? 'FAKE (bench constant)' : 'live UWB'],
    ];

    return (
        <div
            style={{
                position: 'absolute',
                top: 8,
                left: 8,
                zIndex: 10,
                pointerEvents: 'none',
                background: 'rgba(0,0,0,0.72)',
                color: '#e6e6e6',
                font: '11px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                padding: '8px 10px',
                borderRadius: 4,
                minWidth: 260,
            }}
        >
            <div style={{ color: verdictColor, fontWeight: 700, marginBottom: 6 }}>{verdict}</div>
            <table style={{ borderSpacing: 0 }}>
                <tbody>
                    {rows.map(([label, value]) => (
                        <tr key={label}>
                            <td style={{ paddingRight: 10, opacity: 0.65, whiteSpace: 'nowrap' }}>{label}</td>
                            <td style={{ whiteSpace: 'nowrap' }}>{value}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
