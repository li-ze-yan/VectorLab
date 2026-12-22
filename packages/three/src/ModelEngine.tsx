import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { LoadingManager, Mesh, MeshStandardMaterial, type Group } from 'three'
import { useViewport } from '@vector-lab/hooks'
import type { ModelProps } from './index.js'
import { acquireModel } from './resource.js'

function LoadedModel({
  model,
  selected,
  highlight,
  onReady,
  change,
}: Pick<ModelProps, 'highlight' | 'onReady' | 'change'> & { model: Group; selected: boolean }) {
  const invalidate = useThree((state) => state.invalidate)
  useEffect(() => {
    onReady(true)
    return () => onReady(false)
  }, [onReady])
  useEffect(() => {
    model.traverse((item) => {
      if (!(item instanceof Mesh)) return
      const materials = Array.isArray(item.material) ? item.material : [item.material]
      for (const material of materials) {
        if (material instanceof MeshStandardMaterial)
          material.emissive.setHex(selected ? highlight : 0)
      }
    })
    invalidate()
  }, [model, selected, highlight, invalidate])
  return (
    <primitive
      object={model}
      onClick={({ delta }: { delta: number }) => {
        if (delta <= 2) change((state) => ({ ...state, selected: true }))
      }}
      dispose={null}
    />
  )
}

function Orbit({ value: { pose }, change }: Pick<ModelProps, 'value' | 'change'>) {
  const camera = useThree((s) => s.camera)
  const invalidate = useThree((s) => s.invalidate)
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  useLayoutEffect(() => {
    camera.position.setFromSphericalCoords(4.5 / pose.zoom, Math.PI / 2 - pose.pitch, -pose.yaw)
    camera.lookAt(0, 0, 0)
    controls.current?.update()
    invalidate()
  }, [camera, pose, invalidate])
  // 拖动由 OrbitControls 直接更新相机。只在手势结束时更新可访问的读数。
  function sync() {
    const orbit = controls.current
    if (!orbit) return
    const next = {
      yaw: -orbit.getAzimuthalAngle(),
      pitch: Math.PI / 2 - orbit.getPolarAngle(),
      zoom: 4.5 / camera.position.length(),
    }
    change((state) => ({ ...state, pose: next }))
  }
  return (
    <OrbitControls
      ref={controls}
      enableDamping={false}
      enablePan={false}
      minPolarAngle={0.02}
      maxPolarAngle={Math.PI - 0.02}
      minDistance={4.5 / 1.7}
      maxDistance={9}
      onEnd={sync}
    />
  )
}

async function parse(bytes: ArrayBuffer) {
  // 只接受应用随包提供的单文件模型，阻止模型声明另一个网络目标。
  const manager = new LoadingManager().setURLModifier(() => {
    throw new Error('模型包含外部资源')
  })
  const gltf = await new GLTFLoader(manager).parseAsync(bytes, '')
  return gltf.scene
}

export function ModelEngine({
  value,
  change,
  read,
  onReady,
  onFailure,
  highlight,
  frameClass,
}: ModelProps) {
  const { frame, width, height, dpr } = useViewport()
  const [model, loaded] = useState<Group | null>(null)
  const [interaction, renew] = useState(0)

  useLayoutEffect(() => {
    const element = frame.current!
    function lost(event: Event) {
      event.preventDefault()
      onFailure()
    }
    // OrbitControls 在拖动期间监听 ownerDocument。失焦时重建控制器，释放挂起的监听。
    function cancel() {
      renew((version) => version + 1)
    }
    element.addEventListener('webglcontextlost', lost, true)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      element.removeEventListener('webglcontextlost', lost, true)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', cancel)
    }
  }, [frame, onFailure])
  useEffect(() => {
    const probe = document.createElement('canvas').getContext('webgl2')
    if (!probe) {
      onFailure()
      return
    }
    probe.getExtension('WEBGL_lose_context')?.loseContext()
    return acquireModel(read, parse, loaded, onFailure)
  }, [read, onFailure])

  const scale = Math.min(1, width / Math.max(1, height))
  const ratio = Math.min(dpr, 2, Math.sqrt(2_400_000 / Math.max(1, width * height)))
  return (
    <div ref={frame} className={frameClass}>
      {model && width > 0 && height > 0 && (
        <Canvas
          frameloop="demand"
          dpr={ratio}
          camera={{ position: [0, 0, 4.5], fov: 46 }}
          gl={{ antialias: true }}
          onPointerMissed={() => change((state) => ({ ...state, selected: false }))}
        >
          <hemisphereLight intensity={1.7} />
          <directionalLight position={[3, 6, 5]} intensity={3} />
          <directionalLight position={[-4, 1, -3]} intensity={2} />
          <group scale={scale}>
            <LoadedModel
              model={model}
              selected={value.selected}
              highlight={highlight}
              change={change}
              onReady={onReady}
            />
          </group>
          <Orbit key={interaction} value={value} change={change} />
        </Canvas>
      )}
    </div>
  )
}
