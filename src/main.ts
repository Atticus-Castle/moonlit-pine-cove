import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createLakeMaterial } from './water';
import { installAtmosphere } from './atmosphere';
import { shoreControls } from './shore-controls';
import { shorelineReflection } from './reflection';
import { installShoreWind } from './wind';
import { installCanopyLight } from './canopy-light';
import './style.css';

const canvas = document.querySelector<HTMLCanvasElement>('#lake-view')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const buttons = document.querySelector<HTMLElement>('.controls')!;
const music = document.querySelector<HTMLButtonElement>('#music')!;
const soundtrack = document.querySelector<HTMLAudioElement>('#soundtrack')!;
const reset = document.querySelector<HTMLButtonElement>('#reset')!;
const studies = new URLSearchParams(location.search);
const study = import.meta.env.DEV && studies.has('study');

function syncMusicButton() {
  const playing = !soundtrack.paused && !soundtrack.error;
  music.setAttribute('aria-pressed', String(playing));
  music.dataset.label = playing ? '关闭配乐' : '开启配乐';
}

soundtrack.addEventListener('playing', syncMusicButton);
soundtrack.addEventListener('pause', syncMusicButton);
function musicUnavailable() {
  syncMusicButton();
  music.dataset.label = '配乐未能播放，点击重试';
}
soundtrack.addEventListener('error', musicUnavailable);
music.addEventListener('click', async () => {
  if (!soundtrack.paused) {
    soundtrack.pause();
    return;
  }
  try {
    if (soundtrack.error) soundtrack.load();
    await soundtrack.play();
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) musicUnavailable();
  }
});

function daylightFromMoon(scene: THREE.Scene, direction: THREE.Vector3) {
  const moon = new THREE.DirectionalLight(new THREE.Color(1, .947, .875), 1.24);
  moon.target.position.set(0, 3, -27);
  const bearing = direction.clone();
  if (studies.get('directLight') === 'side') bearing.applyAxisAngle(new THREE.Vector3(0,1,0), Math.PI/6);
  if (studies.get('directLight') === 'off' || studies.get('lightStudy') === 'sky') moon.intensity = 0;
  moon.position.copy(moon.target.position).addScaledVector(bearing, 235);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  Object.assign(moon.shadow.camera, { left: -64, right: 64, top: 43, bottom: -25, near: 1, far: 350 });
  moon.shadow.camera.updateProjectionMatrix();
  moon.shadow.normalBias = .012;
  moon.shadow.bias = -.00012;
  scene.add(moon.target, moon);
  if (studies.get('lightStudy') === 'moon') return moon;
  // Hemispherical irradiance reproduces the open-sky fill on upward-facing terrain.
  scene.add(new THREE.HemisphereLight(new THREE.Color(.48, .62, .86), new THREE.Color(.115, .145, .20), 1));
  if (studies.get('lightStudy') === 'sky') return moon;
  const near = new THREE.PointLight(new THREE.Color(.83, .86, 1), 19, 36, 2);
  near.position.set(-5, 6.7, -3.5);
  scene.add(near);
  return moon;
}

type Landmark = { world: [number, number, number]; pixel: [number, number] };
function checkRegistration(root: THREE.Object3D, camera: THREE.PerspectiveCamera) {
  const ref = root.userData.referenceFrame as Record<'moon'|'notch'|'cape'|'stone', Landmark>;
  const measurements = Object.entries(ref).filter(([,p]) => p.world && p.pixel).map(([name,p]) => {
    const v = new THREE.Vector3(...p.world).project(camera);
    const x = (v.x + 1) * 800, y = (1 - v.y) * 450;
    return { name, x, y, error: Math.hypot(x - p.pixel[0], y - p.pixel[1]) };
  });
  console.info('Reference registration (1600 × 900)', JSON.stringify(measurements));
}

// The offline world includes canopy occlusion and separate diffuse/glossy
// light transport. Match those responses without altering the embedded PBR maps.
function matchNightLighting(root: THREE.Object3D) {
  const adjusted = new Set<THREE.Material>();
  const shielded = new Map<THREE.MeshStandardMaterial,THREE.MeshStandardMaterial>();
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    // Blender links the glossy component to individual stones, although
    // the same wet-rock PBR material is shared by several shore meshes.
    if (object.userData.lunarGlints === false && object.material instanceof THREE.MeshStandardMaterial) {
      const original = object.material;
      let shade = shielded.get(original);
      if (!shade) {
        shade = original.clone();
        shade.userData.lunarGlints = false;
        shielded.set(original,shade);
      }
      object.material = shade;
    }
    for (const m of (Array.isArray(object.material) ? object.material : [object.material])) {
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      const ridge = /远脊|近脊/.test(m.name) && object.geometry.hasAttribute('uv1');
      if (ridge) object.geometry.setAttribute('mountainVisibility',object.geometry.getAttribute('uv1'));
      // The two slopes share a material, while sky visibility belongs to each mesh.
      if (adjusted.has(m)) continue;
      adjusted.add(m);
      const pine = /岸松|临岸枝皮|刺柏/.test(m.name);
      const mountain = /远脊|近脊|坡面/.test(m.name);
      const distant = m.name.includes('远脊');
      const beach = /岬角|东岸|水线|林下/.test(m.name);
      const heroStone = m.name.includes('Hornblende schist');
      const overhang = m.userData.overhangSurface;
      const indirect = overhang ? .25 : ridge ? 1.31 : pine ? .28 : mountain ? .71 : beach ? .55 : heroStone ? .99 : .97;
      const direct = overhang === 'blade' ? .94 : overhang === 'twig' ? .73 : overhang === 'bark' ? .58 : ridge ? 1.06 : pine ? .43 : mountain ? .72 : beach ? .72 : 1;
      const wetStone = /近岸片岩/.test(m.name);
      const specular = m.userData.lunarGlints === false ? 0 : overhang === 'blade' ? .88 : overhang === 'twig' ? .51 : overhang === 'bark' ? .36 : pine ? .095 : mountain ? .19 : wetStone ? .038 : .155;
      if (mountain) m.emissiveIntensity *= distant ? .94 : .65;
      m.onBeforeCompile = shader => {
        if (ridge) {
          shader.vertexShader = 'attribute vec2 mountainVisibility; varying vec2 ridgeLight;\n' + shader.vertexShader;
          shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `
            #include <begin_vertex>
            // glTF converts Blender's texture V coordinate to top-down.
            ridgeLight=vec2(mountainVisibility.x,1.0-mountainVisibility.y);
          `);
          shader.fragmentShader = 'varying vec2 ridgeLight;\n' + shader.fragmentShader;
        }
        shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `
          #include <lights_fragment_end>
          reflectedLight.indirectDiffuse *= ${indirect.toFixed(4)};
          ${heroStone ? 'reflectedLight.indirectDiffuse *= vec3(1.015, 1., .985);' : ''}
          ${heroStone && studies.get('lightStudy') !== 'moon' ? `
            #ifdef USE_CLEARCOAT
              vec3 skyRay=inverseTransformDirection(reflect(-geometryViewDir,geometryClearcoatNormal),viewMatrix);
              float skyWindow=smoothstep(-.035,.32,skyRay.y);
              float incidence=saturate(dot(geometryClearcoatNormal,geometryViewDir));
              float wetFresnel=.0204+.9796*pow(1.-incidence,5.);
              reflectedLight.indirectSpecular+=material.clearcoat*wetFresnel*skyWindow*vec3(.069,.091,.127);
            #endif
          ` : ''}
          reflectedLight.directDiffuse *= ${direct.toFixed(4)};
          reflectedLight.directSpecular *= ${specular.toFixed(4)};
          ${ridge ? `reflectedLight.indirectDiffuse *= ridgeLight.x;
                    reflectedLight.directDiffuse *= ridgeLight.y*vec3(.91,.99,1.16);
                    reflectedLight.directSpecular *= ridgeLight.y;` : ''}
        `);
      };
      m.customProgramCacheKey = () => 'night-' + [indirect,direct,specular,heroStone,ridge].join('-');
    }
  });
}

async function start() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 2 ** .12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#36465c');
  const gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + 'moonlit-cove.glb');
  const root = gltf.scene;
  scene.add(root);
  root.updateMatrixWorld(true);
  function required(name: string) {
    const object = root.getObjectByName(name);
    if (!object) throw new Error('缺少场景节点 ' + name);
    return object;
  }
  const imported = required('HeroCamera');
  if (!(imported instanceof THREE.PerspectiveCamera)) throw new Error('HeroCamera 需要透视投影');
  const camera = new THREE.PerspectiveCamera(imported.fov, 16/9, imported.near, imported.far);
  imported.getWorldPosition(camera.position);
  imported.getWorldQuaternion(camera.quaternion);
  camera.updateMatrixWorld();
  if (import.meta.env.DEV) checkRegistration(root, camera);
  const anchor = required('MoonAnchor').getWorldPosition(new THREE.Vector3());
  const direction = required('MoonTarget').getWorldPosition(new THREE.Vector3()).sub(anchor).normalize();
  const waterMesh = required('LakeSurface');
  if (!(waterMesh instanceof THREE.Mesh)) throw new Error('LakeSurface 需要单层网格');
  waterMesh.receiveShadow = true;
  const disc = required('MoonDisc');
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && object !== waterMesh && object !== disc && !object.parent?.name.startsWith('Stars')) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  const moonlight = daylightFromMoon(scene, direction);
  const moonSettings = required('MoonAnchor').userData;
  const angularDiameter = (moonSettings.moonBaseDiameterDeg ?? 0.51) * (moonSettings.moonSizeMultiplier ?? 1);
  const water = createLakeMaterial(direction, THREE.MathUtils.degToRad(angularDiameter * 0.5));
  water.uniforms.uMoonDirection.value.copy(moonlight.position).sub(moonlight.target.position).normalize();
  water.uniforms.uDirectMoon.value = moonlight.intensity / 1.24;
  root.traverse(object => {
    const { clearBedCenter, clearBedRadii } = object.userData;
    if (clearBedCenter && clearBedRadii) {
      water.uniforms.uClearBed.value.set(clearBedCenter[0], clearBedCenter[1], clearBedRadii[0], clearBedRadii[1]);
    }
  });
  let turnFirmament: ((seconds: number) => void) | undefined;
  if (study) {
    waterMesh.material = new THREE.MeshStandardMaterial({ color: 0x1c2936, roughness: .76 });
  } else {
    waterMesh.material = water;
    matchNightLighting(root);
    installCanopyLight(root);
    turnFirmament = await installAtmosphere(scene, direction, anchor, disc, root);
  }
  const wind = study ? undefined : installShoreWind(root);
  const reflect = study ? undefined : shorelineReflection(renderer,scene,waterMesh,disc,water);
  renderer.shadowMap.needsUpdate = true;
  const cameraFov = THREE.MathUtils.degToRad(imported.fov);
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    camera.aspect = w / h;
    // Ultra-wide displays keep the approved horizontal coverage. Portrait shows
    // more vertical context, with a cap to keep the viewer standing on shore.
    const portrait = THREE.MathUtils.clamp((1.40 - camera.aspect)/.95, 0, 1);
    const fov = camera.aspect > 16/9
      ? 2*Math.atan(Math.tan(cameraFov/2) * (16/9) / camera.aspect)
      : cameraFov + THREE.MathUtils.degToRad(14) * portrait;
    camera.fov = THREE.MathUtils.radToDeg(fov);
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.65, Math.sqrt(2600000/(w*h))));
    renderer.setSize(w,h,false);
    dirty = true;
  }
  let dirty = true;
  let paused = study || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function toggleMotion() { paused = !paused; }
  const controls = study ? undefined : shoreControls(camera, canvas, toggleMotion);
  if (controls) reset.addEventListener('click', controls.reset);
  resize();
  new ResizeObserver(resize).observe(canvas);
  await renderer.compileAsync(scene,camera);
  let previous = 0;
  document.addEventListener('visibilitychange', () => { previous = 0; });
  let activeSeconds = 0;
  const windOnly = studies.get('motionStudy') === 'wind';
  const waterHold = studies.get('waterStudy') === '10' ? 10 : 0;
  function frame(now: number) {
    if (document.hidden) { previous = 0; requestAnimationFrame(frame); return; }
    const dt = previous ? Math.max(0,(now-previous)/1000) : 0;
    previous = now;
    const moved = controls?.update(Math.min(dt,.12)) ?? false;
    if (!paused) activeSeconds += dt;
    water.uniforms.uTime.value = windOnly ? 0 : Math.max(0, activeSeconds - waterHold);
    if (!paused || moved || dirty) {
      wind?.setTime(activeSeconds);
      turnFirmament?.(windOnly ? 0 : activeSeconds);
      if (!paused || dirty) renderer.shadowMap.needsUpdate = true;
      reflect?.(camera);
      renderer.render(scene,camera);
      dirty = false;
    }
    if (status.hidden === false) {
      status.hidden = true; buttons.hidden = study; document.documentElement.dataset.ready = 'true';
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

start().catch((error: unknown) => {
  console.error(error);
  status.hidden = false;
  status.textContent = '湖景载入失败，请检查浏览器的 WebGL 2 支持后刷新。';
  status.setAttribute('role', 'alert');
});
