import * as THREE from 'three';

// Use the incident light after Three has tested the animated depth map. Working
// inside the directional-light loop also reuses its visibility sample in the
// reflected camera, with the reflected eye's actual front/back facing normal.
function needleLighting(transmission: number, overhang: boolean) {
  const lights = THREE.ShaderChunk.lights_fragment_begin;
  const directional = lights.indexOf('getDirectionalLightInfo( directionalLight, directLight );');
  const directBRDF = lights.indexOf('RE_Direct(', directional);
  if (directional < 0 || directBRDF < 0) throw new Error('未找到松针定向光着色段');
  // A close needle has a wax cuticle and a thick, absorbing central vein.
  // The optical path increases at oblique incidence (Beer–Lambert).
  const path = overhang
    ? '0.81 * exp(-3.35 * (1.0 / max(backIncidence, .04) - 1.0))'
    : '(.60 + .72 * backIncidence)';
  return lights.slice(0, directBRDF) + /* glsl */`
    // The visible side uses Three's ordinary rough, waxy dielectric BRDF.
    // Only rays incident on the opposite side add a transmitted component.
    float backIncidence = max(0.0, -dot(geometryNormal, directLight.direction));
    vec3 throughNeedle = material.diffuseColor * vec3(1.36, 1.18, 1.57);
    reflectedLight.directDiffuse += throughNeedle * directLight.color *
        (${transmission.toFixed(3)} * backIncidence * ${path});
  ` + lights.slice(directBRDF);
}

export function installCanopyLight(root: THREE.Object3D) {
  const patched = new Set<THREE.Material>();
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const mat of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!(mat instanceof THREE.MeshStandardMaterial) || patched.has(mat)) continue;
      const transmission = mat.userData.needleTransmittance;
      if (typeof transmission !== 'number') continue;
      patched.add(mat);
      const previous = mat.onBeforeCompile;
      const key = mat.customProgramCacheKey();
      const lights = needleLighting(transmission, Boolean(mat.userData.overhangSurface));
      const specular = mat.userData.overhangSurface ? 1.0 : 2.6;
      mat.onBeforeCompile = function(shader, renderer) {
        previous.call(this, shader, renderer);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <lights_fragment_begin>', lights)
          .replace('#include <lights_fragment_end>', `
            #include <lights_fragment_end>
            // Waxy facets have a broader sheen than bark; the GGX lobe retains
            // its true view vector, directional shadow and bent surface normal.
            reflectedLight.directSpecular *= ${specular.toFixed(2)};
            reflectedLight.indirectDiffuse *= 1.45;
          `);
      };
      mat.customProgramCacheKey = () => key + '-thin-needle-' + transmission;
    }
  });
}
