import type { WandPose } from '@ezplayer/ezplayer-core';

/**
 * Latest known wand pose, held outside React.
 *
 * Wand poses arrive at ~20Hz. Putting them in the redux store would re-render
 * the whole preview page twenty times a second to move one cone, so this
 * follows the same pattern as `liveData` (LatestFrameRingBuffer): a mutable
 * holder that the WS layer writes and the render loop samples inside
 * `useFrame`. React never sees the update at all.
 *
 * A module-level singleton is deliberate — it's the only way the app's data
 * storage layer (which owns the socket) and a leaf component several packages
 * down (WandBeam) can meet without threading a prop through every layer in
 * between. It's safe here because there is exactly one player connection per
 * page, the same assumption the WS service itself makes.
 */
/**
 * Diagnostic counters for the wand pipeline, written from both ends.
 *
 * The pose crosses several boundaries between the socket and the screen —
 * WS handler → feed → `useFrame` → mesh transform — and when the beam doesn't
 * appear, every one of those looks identical from the outside: nothing on
 * screen. These counters let `WandDebugOverlay` say which hop is the last one
 * that ran, instead of leaving you to guess.
 *
 * Deliberately a plain mutable object with no subscriptions: it's written at
 * frame rate, and anything reactive here would defeat the point of keeping
 * poses out of React in the first place. Readers poll it.
 */
export interface WandDebugStats {
    /** Poses handed to the feed by the WS layer. Zero means the browser never
     *  received one, so the problem is upstream of the renderer entirely. */
    received: number;
    lastReceivedAt: number | null;
    /** Frames in which WandBeam's useFrame ran. Zero while `received` climbs
     *  means the component isn't mounted in the rendered scene. */
    frames: number;
    /** Renderer's own view of the latest pose. */
    fresh: boolean;
    visible: boolean;
    opacity: number;
    /** Beam length actually used, and the scene size it was derived from. */
    reach: number | null;
    sceneDiagonal: number | null;
    /** Wand tip in normalised device coords. Anything outside [-1,1] on x or y
     *  is off-screen — the beam is drawing correctly, just not where you're
     *  looking. */
    ndc: { x: number; y: number; z: number } | null;
    pos: { x: number; y: number; z: number } | null;
}

export const wandDebug: WandDebugStats = {
    received: 0,
    lastReceivedAt: null,
    frames: 0,
    fresh: false,
    visible: false,
    opacity: 0,
    reach: null,
    sceneDiagonal: null,
    ndc: null,
    pos: null,
};

class WandPoseFeed {
    private pose: WandPose | undefined;

    set(pose: WandPose | undefined): void {
        this.pose = pose;
        if (pose) {
            wandDebug.received++;
            wandDebug.lastReceivedAt = Date.now();
        }
    }

    /** Latest pose, or undefined if none has arrived. Consumers are expected
     *  to check `pose.t` themselves and treat old poses as absent — the feed
     *  doesn't expire anything, since "stale" means different things to a
     *  beam renderer and to a diagnostic readout. */
    get(): WandPose | undefined {
        return this.pose;
    }

    /** Drop the current pose, e.g. on disconnect, so a reconnect doesn't
     *  briefly show the beam wherever it was minutes ago. */
    clear(): void {
        this.pose = undefined;
    }
}

export const wandPoseFeed = new WandPoseFeed();
