/**
 * WandBeam — draws a live "magic wand" pointing ray in the 3D preview.
 *
 * Fed by the `wandPose` key of the player state, which an external tracker
 * pushes in over the client WebSocket (see christmas.wandserver). The pose is
 * already in xLights world space, so there is no coordinate maths here beyond
 * orienting the cone.
 *
 * Structured like MovingHeadBeams: the meshes are created once and then
 * mutated imperatively inside useFrame. React never re-renders on pose
 * updates — at 20Hz that would mean 20 reconciliations a second for something
 * that is just a transform change.
 *
 * The pose arrives over UDP-backed telemetry and can be late, jittery or
 * missing entirely, so the component smooths toward the latest value rather
 * than snapping to it, and fades the beam out if the wand goes quiet.
 */

import React, { useRef, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { WandPose } from '@ezplayer/ezplayer-core';
import { wandPoseFeed, wandDebug } from '../../services/wandPoseFeed';


/** Cone geometry points along +Y by default; we rotate that onto the beam. */
const _yAxis = new THREE.Vector3(0, 1, 0);

// Scratch objects, reused every frame. Allocating Vector3/Quaternion inside
// useFrame would produce garbage at frame rate.
const _targetPos = new THREE.Vector3();
const _targetDir = new THREE.Vector3();
const _negDir = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _center = new THREE.Vector3();
const _box = new THREE.Box3();
const _childBox = new THREE.Box3();
const _size = new THREE.Vector3();
const _ndc = new THREE.Vector3();

/**
 * Bounds of everything in the scene except our own beam.
 *
 * The beam has to be sized in xLights world units, and those have no fixed
 * relationship to metres — this show runs at ~99.5 units/metre, so a wand
 * standing across the street sits ~2000 units out. A fixed length is therefore
 * meaningless: 600 units is a sensible 6 m beam in one layout and an invisible
 * stub 20 m short of the house in another. Measuring the scene lets the beam
 * work at any scale.
 *
 * Our own meshes are excluded, otherwise each frame's beam would enlarge the
 * bounds that size the next frame's beam and it would grow without limit.
 */
function measureScene(scene: THREE.Object3D, exclude: THREE.Object3D | null): THREE.Box3 {
    _box.makeEmpty();
    scene.traverse((o) => {
        const drawable = (o as THREE.Mesh).isMesh === true || (o as THREE.Points).isPoints === true;
        if (!drawable) return;
        for (let p: THREE.Object3D | null = o; p; p = p.parent) {
            if (p === exclude) return;
        }
        _childBox.setFromObject(o);
        if (!_childBox.isEmpty()) _box.union(_childBox);
    });
    return _box;
}

/** Pose older than this means the wand has gone away; fade the beam out. */
const STALE_MS = 1500;
/** Seconds for the fade once stale, and to fade back in on reappearance. */
const FADE_SECONDS = 0.35;

/** Smoothing rate. Higher converges faster but passes through more jitter.
 *  ~12 tracks a briskly-waved wand while still absorbing single bad fixes. */
const SMOOTHING = 12;

/** Fallback cone half-angle when the sender reports no heading accuracy. */
const DEFAULT_HEADING_ACC_DEG = 4;
/** Clamp: a very uncertain heading shouldn't paint the entire scene. */
const MAX_HEADING_ACC_DEG = 25;

/** Beam colour by gesture phase, so the preview doubles as gesture debugging. */
const PHASE_COLORS: Record<string, number> = {
    idle: 0x2a6cff, // dim blue — tracking but nothing happening
    tracking: 0x00d0ff, // cyan — a gesture is being recognised
    armed: 0xffb020, // amber — gesture complete, waiting for the flick
    cast: 0xfff2b0, // near-white — the moment of the cast
};
const DEFAULT_COLOR = 0x2a6cff;

export interface WandBeamProps {
    /** Explicit pose override. Normally omitted — the component samples
     *  `wandPoseFeed` itself so poses never pass through React. Supply this
     *  from tests, Storybook, or any host that has its own pose source. */
    pose?: WandPose;
    /** How far the beam is drawn, in xLights world units. Omit to size it from
     *  the scene bounds, which is what you want for a real layout — see
     *  `measureScene`. Supply it only to pin the length in a test or story. */
    beamLength?: number;
}

export function WandBeam({ pose: poseOverride, beamLength }: WandBeamProps) {
    const { scene } = useThree();

    const groupRef = useRef<THREE.Group>(null);
    const beamRef = useRef<THREE.Mesh>(null);
    const tipRef = useRef<THREE.Mesh>(null);

    /** Scene scale, measured once the scene has geometry in it. Null until then. */
    const scaleRef = useRef<{ reach: number; tipRadius: number; diagonal: number } | null>(null);

    // Smoothed state, held in refs so it survives frames without re-rendering.
    const posRef = useRef(new THREE.Vector3());
    const dirRef = useRef(new THREE.Vector3(0, 0, 1));
    const opacityRef = useRef(0);
    /** False until the first pose lands, so we snap instead of sliding in
     *  from the origin the very first time we see the wand. */
    const seededRef = useRef(false);

    const beamMaterial = useMemo(
        () =>
            new THREE.MeshBasicMaterial({
                color: DEFAULT_COLOR,
                transparent: true,
                opacity: 0,
                // Additive so the beam reads as light rather than a solid
                // object, and so it brightens the props it crosses.
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                side: THREE.DoubleSide,
            }),
        [],
    );
    const tipMaterial = useMemo(
        () =>
            new THREE.MeshBasicMaterial({
                color: DEFAULT_COLOR,
                transparent: true,
                opacity: 0,
                depthWrite: false,
            }),
        [],
    );

    useFrame((state, delta) => {
        // Counted before the ref guard: if this stops climbing, the component
        // isn't in the rendered scene at all, which is a different problem from
        // the beam being drawn somewhere you can't see it.
        wandDebug.frames++;

        const beam = beamRef.current;
        const tip = tipRef.current;
        if (!beam || !tip) return;

        // Guard against a huge delta after the tab has been backgrounded,
        // which would otherwise make the smoothing overshoot wildly.
        const dt = Math.min(delta, 0.1);

        // Sampled per frame rather than read from props: the WS layer writes
        // straight into the feed, so poses reach the beam without a render.
        const pose = poseOverride ?? wandPoseFeed.get();

        const fresh = pose !== undefined && Date.now() - pose.t < STALE_MS;
        wandDebug.fresh = fresh;


        // Fade toward 1 while we have a live pose, toward 0 once it goes
        // stale. This is what makes a dropped wand disappear gracefully
        // rather than leaving a beam frozen across the yard.
        const targetOpacity = fresh ? 1 : 0;
        const fadeStep = dt / FADE_SECONDS;
        opacityRef.current +=
            THREE.MathUtils.clamp(targetOpacity - opacityRef.current, -fadeStep, fadeStep);

        wandDebug.opacity = opacityRef.current;

        if (opacityRef.current <= 0.001) {
            beam.visible = false;
            tip.visible = false;
            wandDebug.visible = false;
            // Drop the seed so the next appearance snaps to the real position
            // instead of sweeping across the scene from wherever it died.
            seededRef.current = false;
            return;
        }
        beam.visible = true;
        tip.visible = true;
        wandDebug.visible = true;

        if (pose) {
            _targetPos.set(pose.pos.x, pose.pos.y, pose.pos.z);
            _targetDir.set(pose.dir.x, pose.dir.y, pose.dir.z);
            // A zero/degenerate direction would produce a NaN quaternion and
            // blank the whole canvas, so fall back to the last good one.
            if (_targetDir.lengthSq() < 1e-9) {
                _targetDir.copy(dirRef.current);
            } else {
                _targetDir.normalize();
            }

            if (!seededRef.current) {
                posRef.current.copy(_targetPos);
                dirRef.current.copy(_targetDir);
                seededRef.current = true;
            } else {
                // Exponential smoothing, framerate-independent.
                const t = 1 - Math.exp(-SMOOTHING * dt);
                posRef.current.lerp(_targetPos, t);
                dirRef.current.lerp(_targetDir, t).normalize();
            }
        }

        const pos = posRef.current;
        const dir = dirRef.current;

        // Measured lazily: on the first frames the house mesh is still loading and
        // the scene would measure empty or tiny. Retry until it looks real, then
        // latch — the layout doesn't change size afterwards.
        if (!scaleRef.current) {
            const box = measureScene(scene, groupRef.current);
            if (!box.isEmpty()) {
                box.getSize(_size);
                const diagonal = _size.length();
                if (diagonal > 1) {
                    box.getCenter(_center);
                    // Long enough to cross the scene from wherever the caster is
                    // standing, so the beam always visibly reaches what it points at.
                    const reach = Math.max(diagonal, pos.distanceTo(_center)) * 1.25;
                    scaleRef.current = { reach, tipRadius: Math.max(diagonal * 0.006, 1), diagonal };
                }
            }
        }

        const effectiveLength = beamLength ?? scaleRef.current?.reach ?? 600;
        const tipRadius = scaleRef.current?.tipRadius ?? 4;

        // Cone's apex is at +Y/2 in local space, so mapping +Y onto -dir puts
        // the point at the wand and the wide end downrange — a beam spreading
        // away from the caster rather than converging on them.
        _negDir.copy(dir).negate();
        _quat.setFromUnitVectors(_yAxis, _negDir);

        const accDeg = Math.min(pose?.headingAccDeg ?? DEFAULT_HEADING_ACC_DEG, MAX_HEADING_ACC_DEG);
        // The cone's width is the reported heading uncertainty made visible:
        // a poorly-calibrated magnetometer produces a visibly sloppier beam.
        const endRadius = effectiveLength * Math.tan(THREE.MathUtils.degToRad(accDeg));

        _center.copy(dir).multiplyScalar(effectiveLength / 2).add(pos);
        beam.position.copy(_center);
        beam.quaternion.copy(_quat);
        beam.scale.set(Math.max(endRadius, 0.5), effectiveLength, Math.max(endRadius, 0.5));

        tip.position.copy(pos);
        tip.scale.setScalar(tipRadius);

        wandDebug.reach = effectiveLength;
        wandDebug.sceneDiagonal = scaleRef.current?.diagonal ?? null;
        wandDebug.pos = { x: pos.x, y: pos.y, z: pos.z };
        // Where the wand tip lands on screen. If this is outside [-1,1] the beam
        // is being drawn correctly and the camera simply isn't pointed at it.
        _ndc.copy(pos).project(state.camera);
        wandDebug.ndc = { x: _ndc.x, y: _ndc.y, z: _ndc.z };

        const color = PHASE_COLORS[pose?.phase ?? ''] ?? DEFAULT_COLOR;
        beamMaterial.color.setHex(color);
        tipMaterial.color.setHex(color);
        // The cone is long and mostly empty air; at full opacity it looks like
        // a solid horn. The tip stays brighter so the wand itself is findable.
        beamMaterial.opacity = opacityRef.current * 0.18;
        tipMaterial.opacity = opacityRef.current * 0.9;
    });

    return (
        <group ref={groupRef}>
            {/* Unit cone, scaled every frame. frustumCulled off because the
                bounding volume is computed from the unscaled geometry and
                would cull the beam as soon as the wand left the view. */}
            <mesh ref={beamRef} visible={false} frustumCulled={false} material={beamMaterial}>
                <coneGeometry args={[1, 1, 20, 1, true]} />
            </mesh>
            {/* Unit sphere, scaled to the scene like the cone. */}
            <mesh ref={tipRef} visible={false} frustumCulled={false} material={tipMaterial}>
                <sphereGeometry args={[1, 12, 12]} />
            </mesh>
        </group>
    );
}
