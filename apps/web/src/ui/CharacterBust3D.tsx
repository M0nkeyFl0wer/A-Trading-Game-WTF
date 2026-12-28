import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import type { CharacterMedia, TellExpression } from '../lib/characterMedia';
import { voiceService } from '../lib/elevenlabs';

export interface CharacterBust3DProps {
  media: CharacterMedia;
  expression: TellExpression;
  reducedMotion?: boolean;
  speaking?: boolean;
  onWebGLFailure?: () => void;
}

const EXPRESSION_MORPH_KEYS: Array<Exclude<TellExpression, 'neutral'>> = [
  'confident',
  'nervous',
  'gloating',
  'tilted',
];

interface BustMeshProps {
  media: CharacterMedia;
  expression: TellExpression;
  reducedMotion: boolean;
  speaking: boolean;
}

function BustModel({ media, expression, reducedMotion, speaking }: BustMeshProps) {
  const gltf = useGLTF(media.model3d.glb);
  const groupRef = useRef<THREE.Group>(null);

  // Clone scene graph per instance so morphTargetInfluences never clash if two busts mount.
  const clonedScene = useMemo(() => {
    const clone = gltf.scene.clone(true);
    clone.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh && mesh.morphTargetInfluences) {
        mesh.morphTargetInfluences = [...mesh.morphTargetInfluences];
      }
    });
    return clone;
  }, [gltf.scene]);

  const morphMeshes = useMemo(() => {
    const list: THREE.Mesh[] = [];
    clonedScene.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh && mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
        list.push(mesh);
      }
    });
    return list;
  }, [clonedScene]);

  useFrame((state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.1);
    const t = state.clock.getElapsedTime();

    // Subtle procedural idle life (breathing + gentle head drift)
    if (groupRef.current) {
      if (reducedMotion) {
        groupRef.current.rotation.y = 0;
        groupRef.current.position.y = 0;
      } else {
        groupRef.current.rotation.y = Math.sin(t * 0.85) * 0.065;
        groupRef.current.position.y = Math.sin(t * 1.6) * 0.008;
      }
    }

    // Audio-reactive mouthOpen morph driven by ElevenLabs AnalyserNode
    const audioLevel = voiceService.getSpeechLevel(media.voiceId);
    const mouthTarget = audioLevel > 0 ? audioLevel : speaking && !reducedMotion ? 0.25 + 0.2 * Math.abs(Math.sin(t * 9)) : 0;

    for (const mesh of morphMeshes) {
      const dict = mesh.morphTargetDictionary!;
      const influences = mesh.morphTargetInfluences!;

      for (const exprKey of EXPRESSION_MORPH_KEYS) {
        const targetName = media.model3d.morphTargets[exprKey];
        const idx = dict[targetName];
        if (idx === undefined) continue;
        const desired = expression === exprKey ? 1 : 0;
        influences[idx] = reducedMotion
          ? desired
          : THREE.MathUtils.damp(influences[idx], desired, 7.5, dt);
      }

      const mouthIdx = dict[media.model3d.morphTargets.mouthOpen];
      if (mouthIdx !== undefined) {
        influences[mouthIdx] = reducedMotion
          ? 0
          : THREE.MathUtils.damp(influences[mouthIdx], mouthTarget, 18, dt);
      }
    }
  });

  return (
    <group ref={groupRef}>
      <primitive object={clonedScene} />
    </group>
  );
}

export default function CharacterBust3D({
  media,
  expression,
  reducedMotion = false,
  speaking = false,
  onWebGLFailure,
}: CharacterBust3DProps) {
  const canvasDomRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = canvasDomRef.current;
    if (!el || !onWebGLFailure) return;
    const handleLost = (e: Event) => {
      e.preventDefault();
      onWebGLFailure();
    };
    el.addEventListener('webglcontextlost', handleLost, false);
    return () => {
      el.removeEventListener('webglcontextlost', handleLost, false);
    };
  }, [onWebGLFailure]);

  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [0, 0.24, 2.45], fov: 27, near: 0.1, far: 25 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'low-power' }}
      onCreated={({ gl, camera }) => {
        canvasDomRef.current = gl.domElement;
        camera.lookAt(0, 0.19, 0);
      }}
      style={{ width: '100%', height: '100%', display: 'block' }}
    >
      <color attach="background" args={['#0f172a']} />
      <ambientLight intensity={0.75} color="#cbd5e1" />
      <directionalLight position={[-1.6, 1.4, 2.0]} intensity={1.75} color="#fff5e6" />
      <directionalLight position={[1.8, 0.5, 1.4]} intensity={0.65} color="#cbd5e1" />
      <pointLight position={[1.2, 1.1, -1.5]} intensity={4.5} color={media.accentColor} />
      <BustModel
        media={media}
        expression={expression}
        reducedMotion={reducedMotion}
        speaking={speaking}
      />
    </Canvas>
  );
}
