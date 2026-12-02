import * as THREE from 'three';
import { coveMistGLSL } from './atmosphere';

// Analytic slopes of two tileable, narrow-band wind spectra. Integer Fourier
// frequencies keep the edge continuous, so the same small mipmapped texture
// works for the foreground and for waves a fraction of a pixel wide.
function windSlopes(): THREE.DataTexture {
  const size = 256;
  const modes = 54;
  let seed = 617398;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 0x100000000;
  }
  const slopes = new Float32Array(4 * size * size);
  const tau = Math.PI * 2;
  for (let layer = 0; layer < 2; layer++) {
    for (let i = 0; i < modes; i++) {
      const ky = Math.round(5 + (layer ? 45 : 28) * Math.pow(random(), 1.24));
      const kx = Math.round(ky * (random() - 0.5) * (layer ? 1.10 : 0.74));
      const angle = random() * tau;
      const amplitude = (0.4 + random() * 0.6) / ky;
      // exp(i*k*x) separates into two periodic one-dimensional tables.
      const cosX = new Float32Array(size), sinX = new Float32Array(size);
      for (let x = 0; x < size; x++) {
        cosX[x] = Math.cos(tau * kx * x / size);
        sinX[x] = Math.sin(tau * kx * x / size);
      }
      for (let y = 0; y < size; y++) {
        const phase = angle + tau * ky * y / size;
        const cosY = Math.cos(phase) * amplitude;
        const sinY = Math.sin(phase) * amplitude;
        for (let x = 0; x < size; x++) {
          const wave = cosX[x] * cosY - sinX[x] * sinY;
          const index = (y * size + x) * 4 + layer * 2;
          slopes[index] += kx * wave;
          slopes[index + 1] += ky * wave;
        }
      }
    }
  }
  const squareSums = [0, 0, 0, 0];
  for (let i = 0; i < slopes.length; i++) squareSums[i % 4] += slopes[i] * slopes[i];
  const scales = squareSums.map((s) => 0.16 * size / Math.sqrt(s));
  const bytes = new Uint8Array(slopes.length);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.round(255 * THREE.MathUtils.clamp(0.5 + slopes[i] * scales[i % 4], 0, 1));
  }
  const map = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
  map.name = 'Wind on the lake · two ripple slopes';
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

// Millimetric lapping reaches the carved toe of the near slab. The camera and
// reflection plane retain mean lake level. Only this small area is tessellated.
const shoreRipple = /* glsl */ `
  float toeEnvelope(vec2 p) {
    vec2 q=(p-vec2(-1.25,1.60))/vec2(2.07,1.45);
    return 1.0-smoothstep(.46,1.0,length(q));
  }
  vec2 toePhase(vec2 p,float t) {
    return vec2(dot(p,vec2(2.8,8.3))-.93*t,dot(p,vec2(-5.7,4.4))-1.17*t);
  }
`;

const vertexShader = /* glsl */ `
  #include <common>
  #include <shadowmap_pars_vertex>
  ${shoreRipple}
  uniform float uTime;
  varying vec3 vLakePosition;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vec2 p=vec2(worldPosition.x,-worldPosition.z);
    worldPosition.y+=toeEnvelope(p)*dot(sin(toePhase(p,uTime)),vec2(.0048,.0023));
    vec3 transformedNormal = normalize(normalMatrix*normal);
    #include <shadowmap_vertex>
    vLakePosition = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const fragmentShader = /* glsl */ `
  ${coveMistGLSL}
  #include <common>
  #include <packing>
  #include <shadowmap_pars_fragment>
  uniform bool receiveShadow;
  #include <shadowmask_pars_fragment>
  uniform vec3 uMoonDirection;
  uniform float uMoonAngularRadius;
  uniform float uDirectMoon;
  uniform vec4 uClearBed;
  ${shoreRipple}
  uniform float uTime;
  uniform sampler2D uWind;
  uniform sampler2D uReflection;
  uniform mat4 uReflectionMatrix;
  uniform float uHasReflection;
  uniform float uHasReflectionDepth;
  uniform sampler2D uReflectionDepth;
  uniform mat4 uReflectionInverseVP;
  varying vec3 vLakePosition;

  // The five sheltered regions and their prevailing wind bearings are in
  // the Blender lake's metre coordinates. They remain fixed when the eye moves.
  float shelter(vec2 p, vec2 center, vec2 axes, vec2 wind) {
    vec2 d = p-center;
    vec2 q = vec2(dot(d,wind),dot(d,vec2(-wind.y,wind.x)))/axes;
    return 1.0-smoothstep(0.04,1.0,dot(q,q));
  }

  float exposureAt(vec2 p) {
    float lee = shelter(p,vec2(-0.15,0.92),vec2(2.55,0.80),vec2(0.84,-0.5426));
    lee = max(lee,shelter(p,vec2(1.61,4.91),vec2(1.42,0.54),vec2(0.86,-0.5103)));
    lee = max(lee,shelter(p,vec2(-5.4,7.0),vec2(7.4,2.2),vec2(0.61,-0.7924)));
    lee = max(lee,shelter(p,vec2(1.5,30.8),vec2(8.8,2.9),vec2(0.90,0.4359)));
    lee = max(lee,shelter(p,vec2(20.8,49.5),vec2(13.5,4.8),vec2(0.15,0.9887)));
    float localWind = 0.59*sin(dot(p,vec2(0.53,0.37))+1.39)
                    + 0.41*sin(dot(p,vec2(0.28,-0.77))+2.72);
    return mix(0.33,1.0,smoothstep(-0.58,0.54,localWind))*(1.0-0.94*lee);
  }

  // A small set of finite-length wave trains cross at different angles.
  // Neighbouring wavelengths travel at different phase speeds; their beats
  // make each patch of favourable facets build, then fall away again.
  vec2 waveTrain(vec2 p, float t, vec2 wave, vec2 side, float phase, float slope) {
    vec2 k = wave + 0.13*side;
    vec2 l = 0.78*wave - 0.31*side;
    float u = dot(p,k) - t*0.49*sqrt(length(k)) + phase;
    float v = dot(p,l) - t*0.49*sqrt(length(l)) - 1.31*phase;
    float attenuationU = exp(-0.10*(dFdx(u)*dFdx(u)+dFdy(u)*dFdy(u)));
    float attenuationV = exp(-0.10*(dFdx(v)*dFdx(v)+dFdy(v)*dFdy(v)));
    return slope*(0.58*normalize(k)*cos(u)*attenuationU
                 +0.42*normalize(l)*cos(v)*attenuationV);
  }

  void main() {
    // p is in metres, x east, y north (glTF world -Z).
    vec2 p = vec2(vLakePosition.x,-vLakePosition.z);
    float t = uTime;
    vec2 drift = t * vec2(0.0007, -0.0028);
    float exposure = exposureAt(p);
    float bend = 0.59*sin(dot(p,vec2(0.79,0.19))+0.7)
               + 0.47*sin(dot(p,vec2(0.34,-0.33))+1.8);
    vec2 swellCoords = vec2(1.24*p.x,p.y+bend);
    vec2 fineCoords = vec2(0.93*p.x+0.16*p.y, p.y-0.24*p.x
                          + 0.24*sin(dot(p,vec2(0.53,-0.79))+0.4));
    vec2 fetch = texture2D(uWind,p/43.0+drift).rg-0.5;
    vec2 swell = texture2D(uWind,swellCoords*vec2(0.169,0.222)+0.045*fetch+drift*1.40).rg-0.5;
    vec2 chop = texture2D(uWind,fineCoords*vec2(0.33,0.395)-0.045*fetch+t*vec2(-0.0021,-0.0049)).ba-0.5;
    float footprint = max(length(dFdx(p)),length(dFdy(p)));
    float farWater = smoothstep(0.04,0.70,footprint);
    // Derivative of the distorted phase along east, for inclined windward faces.
    float turn = 0.4661*cos(dot(p,vec2(0.79,0.19))+0.7)
               + 0.1598*cos(dot(p,vec2(0.34,-0.33))+1.8);
    vec2 slope = vec2(0.162*swell.x+turn*0.27*swell.y,0.27*swell.y)
               + vec2(0.095*chop.x-0.043*chop.y,0.140*chop.y);
    slope = slope*(0.15+0.85*exposure)+fetch*vec2(0.017,0.035);
    vec2 longSwells = texture2D(uWind,swellCoords*vec2(0.031,0.035)+0.22*drift).rg-0.5;
    slope += longSwells*vec2(0.085,0.14)*exposure;
    vec2 trains = waveTrain(p,t,vec2(1.57,4.82),vec2(2.8,-0.6),1.72,0.096)
                + waveTrain(p,t,vec2(-4.12,7.37),vec2(3.2,1.6),3.41,0.079)
                + waveTrain(p,t,vec2(5.14,12.62),vec2(-3.5,1.3),-0.84,0.058)
                + waveTrain(p,t,vec2(2.03,1.31),vec2(-0.63,1.42),0.97,0.115);
    slope += trains*(0.14+0.86*sqrt(exposure));
    // Short oblique capillaries run across the shoulders of the long crests.
    // Mip filtering merges the individual returns once they become subpixel.
    vec2 catspaw = texture2D(uWind,
        vec2(0.38*p.x-0.37*p.y,0.42*p.x+0.25*p.y) + 0.023*fetch
        + t*vec2(0.0031,-0.0037)).ba - 0.5;
    slope += vec2(0.11*catspaw.x+0.051*catspaw.y,-0.057*catspaw.x+0.043*catspaw.y)
             *(0.21+0.79*exposure);
    vec2 toe=cos(toePhase(p,t))*toeEnvelope(p);
    slope+=.0048*vec2(2.8,8.3)*toe.x+.0023*vec2(-5.7,4.4)*toe.y;
    vec3 N = normalize(vec3(-slope.x,1.0,slope.y));
    vec3 V = normalize(cameraPosition - vLakePosition);
    vec2 sight = vLakePosition.xz-cameraPosition.xz;
    float range = max(0.1,length(sight));
    vec3 reflected = reflect(-V,N);
    float away = smoothstep(5.0,21.0,range);
    vec3 body = mix(vec3(0.0100,0.0145,0.0205), vec3(0.0165,0.0228,0.0305), away);
    body *= 0.99 + 0.07*fetch.y + exposure*(0.10*swell.x + 0.045*chop.y);
    if (uHasReflection > 0.5) {
      vec4 projected = uReflectionMatrix * vec4(vLakePosition,1.0);
      vec2 uv = projected.xy / projected.w;
      float distanceToBank = 220.;
      if (uHasReflectionDepth > 0.5) {
        vec2 depthUV=clamp(uv,vec2(0.001),vec2(0.999));
        float depth=texture2D(uReflectionDepth,depthUV).r;
        if (depth<0.999999) {
          vec4 hit=uReflectionInverseVP*vec4(depthUV*2.0-1.0,depth*2.0-1.0,1.0);
          distanceToBank=length(hit.xyz/hit.w-vLakePosition);
        }
      }
      // The same tilted facet aims at the reflected bank and at the moon.
      // A reflected object touching the water has almost no angular parallax;
      // its displaced sampling footprint grows continuously toward open water.
      vec3 flatRay=vec3(-V.x,V.y,-V.z);
      float contact=1.0-smoothstep(0.06,1.35,distanceToBank);
      float lever=clamp(distanceToBank/max(range+distanceToBank,.001),0.,1.);
      vec3 angularDelta=(reflected-flatRay)*lever*(0.068+0.085*exposure);
      vec4 deltaProjection=uReflectionMatrix*vec4(angularDelta,0.);
      vec2 offset=(deltaProjection.xy-uv*deltaProjection.w)/max(0.5,1.+deltaProjection.w);
      vec2 q=clamp(uv+offset,vec2(.001),vec2(.999));
      float glossBlur=.00085+(.0018+.0026*exposure)*lever;
      vec2 blur=vec2(glossBlur*.52,glossBlur);
      vec3 mirrored=texture2D(uReflection,q).rgb*.52
                   +(texture2D(uReflection,q+blur).rgb+texture2D(uReflection,q-blur).rgb)*.24;
      float luma=dot(mirrored,vec3(.2126,.7152,.0722));
      // Open water reflects a dimmer sky at steep viewing angles. At grazing
      // angles the distinct radiances of granite and forest contribute strongly.
      vec3 bank=mirrored*(.90/(1.+7.0*luma))*vec3(.88,.96,1.0);
      float fresnel=.0204+.9796*pow(1.-max(0.,V.y),5.);
      float weight=mix(.16+.62*fresnel,.68,contact);
      body=mix(body,bank,weight);
    }
    // A diffuse sky lifts a few exposed facets. The packet is tied to
    // travelling slopes in world space and has no privileged azimuth.
    float skyFacets = smoothstep(0.15,0.43,swell.y+0.42*chop.y-0.18*fetch.x)
                    * smoothstep(-0.11,0.24,chop.x+0.36*swell.x);
    vec3 color = body + vec3(0.0008,0.0011,0.0015)*skyFacets*exposure*(1.0-farWater);
    // The finite disc contributes to a resolved facet only where
    // their two slopes meet its half vector. The directional shadow map
    // excludes water hidden from the source by the cape and real shore stones.
    vec3 L=normalize(uMoonDirection);
    vec3 H=normalize(V+L);
    vec2 moonAlong=normalize(L.xz),moonAcross=vec2(-moonAlong.y,moonAlong.x);
    vec2 mismatch=H.xz/max(0.001,H.y)-N.xz/N.y;
    vec2 rough=mix(vec2(0.024,0.019),vec2(0.065,0.051),farWater);
    // Project the finite source aperture into half-vector slope space.
    // At grazing incidence azimuth is more sensitive than elevation.
    float sourceSlope=sin(uMoonAngularRadius)/max(.18,length(V+L));
    vec2 aperture=vec2(.44*sourceSlope,.25*uMoonAngularRadius);
    rough=sqrt(rough*rough+aperture*aperture);
    vec2 angularError=vec2(dot(mismatch,moonAcross),dot(mismatch,moonAlong))/rough;
    float distribution=exp(-0.56*dot(angularError,angularError));
    float moonFresnel=0.0204+0.9796*pow(1.0-clamp(dot(V,H),0.0,1.0),5.0);
    float litFacet=smoothstep(0.0,0.06,dot(N,L))*smoothstep(0.0,0.08,dot(N,V));
    float gust=0.26+0.74*smoothstep(-0.20,0.20,fetch.x+0.45*fetch.y);
    float direct=4.30*distribution*moonFresnel*litFacet*exposure*gust;
    direct*=uDirectMoon*mix(1.0,0.37,farWater)*getShadowMask();
    // A finite lunar disc limits how much radiance the narrowest facet can
    // return. The smooth shoulder keeps the few strongest crests below the disc.
    direct = direct / (1.0 + 0.19*direct);
    color+=vec3(0.974,0.976,1.0)*direct;
    color = applyCoveMist(color,cameraPosition,vLakePosition,uMoonDirection);
    // Recover the actual submerged gravel through a few centimetres of water.
    // At a grazing viewing angle surface reflection takes precedence.
    vec2 bed=p-uClearBed.xy;
    bed.y-=.18*bed.x;
    float shallows=1.-smoothstep(.29,.95,length(bed/max(uClearBed.zw,vec2(.001))));
    float transmission=.27*shallows*smoothstep(.09,.33,max(dot(N,V),0.));
    gl_FragColor=vec4(color,1.0-transmission);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createLakeMaterial(moonDirection: THREE.Vector3, angularRadius: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'LakeSurface · reflected lunar disc and moving wind ripples',
    vertexShader,
    fragmentShader,
    lights: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
      uMoonDirection: { value: moonDirection.clone().normalize() },
      uMoonAngularRadius: {value: angularRadius},
      uTime: { value: 0 },
      uDirectMoon: { value: 1 },
      uClearBed: { value: new THREE.Vector4(0,0,0,0) },
      uWind: { value: windSlopes() },
      uReflection: { value: null },
      uReflectionMatrix: { value: new THREE.Matrix4() },
      uHasReflection: { value: 0 },
      uHasReflectionDepth: { value: 0 },
      uReflectionDepth: { value: null },
      uReflectionInverseVP: { value: new THREE.Matrix4() },
    },
    transparent: true,
    toneMapped: true,
    depthWrite: true,
    depthTest: true,
  });
}
