import {
  DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Material, Matrix4,
  Mesh, MeshDepthMaterial, Object3D, RGBADepthPacking, Vector3
} from 'three';

type Response = { delay: number; phase: number; stiffness: number };
type Bend = { wood: number; spray: number };

// Wind travels off the lake and across the point. The second, wider swell is
// deliberately weaker. The small negative tail is a branch returning past rest.
function pulse(t: number, center: number, width: number) {
  const u = (t - center + 15) / 30;
  const d = ((u - Math.floor(u)) * 30 - 15) / width;
  return Math.exp(-d * d);
}

function pressure(t: number, phase: number) {
  const breeze = .35 * Math.sin(1.34 * t + phase)
    + .22 * Math.sin(.78 * t - .61 * phase) + .09 * Math.sin(2.08 * t + .37 * phase);
  return breeze + 1.36 * pulse(t, 6.2, 1.03) - .39 * pulse(t, 8.15, .81)
    + 1.09 * pulse(t, 21.4, 1.81) - .29 * pulse(t, 24.28, 1.05);
}

function responseAt(time: number, tree: Response, bend: Bend) {
  const t = time - tree.delay;
  // The terminal spray flexes after the supporting wood catches the gust.
  bend.wood = pressure(t, tree.phase) * tree.stiffness;
  bend.spray = pressure(t - .24, tree.phase + .06) * tree.stiffness;
}

const common = /* glsl */`
#ifdef USE_INSTANCING
 attribute vec2 windBend;
 attribute vec3 windBearing;
#else
 uniform vec2 windBend;
 uniform vec3 windBearing;
#endif

void shoreFlex(vec3 p, out float stem, out float tip, out vec3 ds, out vec3 dt) {
#ifdef WIND_OVERHANG
 // The photographed, nearly horizontal limb grows left and out over the water.
 // Weight follows its reach from the upright trunk. All needles in a spray
 // inherit the same continuous field as the wood that supports them.
 vec3 slope = vec3(-.162, 0.0, -.087);
 float raw = dot(p - vec3(5.65, 0.0, -.45), slope);
 float reach = clamp(raw, 0.0, 1.18);
 vec3 dr = raw > 0.0 && raw < 1.18 ? slope : vec3(0.0);
 stem = .019 * reach * reach;
 ds = .038 * reach * dr;
 tip = .028 * reach * reach * reach;
 dt = .084 * reach * reach * dr;
 // Adjacent terminal shoots twist together around short lengths of live wood.
 // Differentiating this displacement rotates the wax facets with their shoot.
 vec3 shootBearing = vec3(8.4, 3.5, -6.8);
 float shoot = dot(p, shootBearing);
 float torsion = .014 * reach * reach * reach;
 tip += torsion * sin(shoot);
 dt += .042 * reach * reach * dr * sin(shoot) + torsion * cos(shoot) * shootBearing;
#else
 // Prototypes have unit stem height. Branch radius is measured from this
 // growth habit's leaning leader, so interior wood stays much stiffer.
 float h = clamp(p.y, 0.0, 1.08);
 float lean = WIND_LEAN * h * h;
 vec2 arm = vec2(p.x - lean, p.z);
 float r = max(length(arm), .001);
 vec3 dr = vec3(arm.x, -arm.x * 2.0 * WIND_LEAN * h, arm.y) / r;
 stem = .020 * h * h;
 ds = vec3(0.0, .040 * h, 0.0);
 float outer = max(r - .038, 0.0);
 float compliance = 1.0 / (1.0 + 10.0 * outer * outer);
 tip = .87 * outer * outer * compliance + .009 * h * h * h;
 dt = 1.74 * outer * compliance * compliance * dr + vec3(0.0, .027 * h * h, 0.0);
#endif
}

void shoreBend(vec3 p, out vec3 offset, inout vec3 n) {
 float stem, tip; vec3 ds, dt;
 shoreFlex(p, stem, tip, ds, dt);
 vec3 a = windBearing * windBend.x;
 vec3 b = (windBearing + vec3(0.0, -.48, 0.0)) * windBend.y;
 offset = a * stem + b * tip;
 // Cofactors of I + a (grad stem)^T + b (grad tip)^T give the exact normal
 // of the bent surface, including both lit needle facets and shadow casters.
 vec3 crossTerms = cross(ds, dt) * dot(cross(a, b), n);
 n = (1.0 + dot(a,ds) + dot(b,dt)) * n
   - ds * dot(a, n) - dt * dot(b, n) + crossTerms;
}
`;

function patchShader(material: Material, near: boolean, lean: number, bend: { value: number[] }, bearing: { value: Vector3 }, depth: boolean) {
  const previous = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = function(shader, renderer) {
    previous.call(this, shader, renderer);
    shader.uniforms.windBend = bend;
    shader.uniforms.windBearing = bearing;
    const defines = near ? '#define WIND_OVERHANG\n' : '#define WIND_LEAN ' + lean.toFixed(3) + '\n';
    shader.vertexShader = defines + common + shader.vertexShader;
    if (depth) {
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vec3 windOffset, unusedNormal = vec3(0.0);
        shoreBend(position, windOffset, unusedNormal);
        transformed += windOffset;
      `);
    } else {
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `
        #include <beginnormal_vertex>
        vec3 windOffset;
        shoreBend(position, windOffset, objectNormal);
      `).replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += windOffset;');
    }
  };
  material.customProgramCacheKey = () => key + '/wind/' + [near, lean, depth].join('/');
}

function propagation(matrix: Matrix4, bearing: Vector3): Response {
  const base = new Vector3().setFromMatrixPosition(matrix);
  // Front advances from the outer pine at x=-4.4 west through the next two
  // crowns (-6.17 and -7.9m). The small depth term follows the curved shore.
  const delay = Math.min(5.8, Math.max(.78, 1.05 - .405 * (base.x + 4.4) + .049 * (base.z + 31.9)));
  const seed = Math.sin(base.x * 1.39 + base.z * 2.73);
  const h = new Vector3().setFromMatrixColumn(matrix, 1).length();
  const inverse = matrix.clone().invert();
  // Convert one crown-height of wind in world space to local coordinates,
  // preserving each instance's original yaw, pitch and nonuniform scale.
  const rest = base.clone().applyMatrix4(inverse);
  bearing.set(-.85, -.235 + .06 * seed, -.20 + .11 * seed)
    .multiplyScalar(h).add(base).applyMatrix4(inverse).sub(rest);
  return {delay, phase: seed * .47, stiffness: .88 + .21 * seed};
}

export function installShoreWind(root: Object3D) {
  const updates: ((t: number) => void)[] = [];
  const sample: Bend = {wood: 0, spray: 0};
  const groves = new Map<Object3D, {bends: InstancedBufferAttribute; bearings: InstancedBufferAttribute}>();
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
    let node: Object3D | null = object;
    let near = false;
    let name = '';
    while (node && node !== root) {
      if (/临水斜松|Needled.lower.fork|Overhanging.shore.pine/i.test(node.name)) {
        near = true; break;
      }
      if (/^Pine|^岸松/.test(node.name) || node.userData.planting_seed !== undefined) {
        name = node.userData['冠形'] ?? node.name; break;
      }
      node = node.parent;
    }
    if (!near && !name) return;
    const lean = /风偏斜冠|Windswept/.test(name) ? .198 : /疏层老松|whorls/i.test(name) ? .058 : .032;
    const bend = {value: [0,0]};
    const bearing = {value: new Vector3(-.94, -.32, -.13)};
    if (object instanceof InstancedMesh) {
      // GLTFLoader splits one multi-material grove into primitives. Bark, wood
      // and needles of the same tree must read exactly the same instance data.
      const group = object.parent ?? object;
      let grove = groves.get(group);
      if (!grove) {
        const bends = new InstancedBufferAttribute(new Float32Array(object.count * 2), 2).setUsage(DynamicDrawUsage);
        const bearings = new InstancedBufferAttribute(new Float32Array(object.count * 3), 3);
        grove = {bends, bearings};
        groves.set(group, grove);
        const trees: Response[] = [];
        const transform = new Matrix4(), direction = new Vector3();
        for (let i = 0; i < object.count; ++i) {
          object.getMatrixAt(i, transform);
          transform.premultiply(object.matrixWorld);
          trees.push(propagation(transform, direction));
          bearings.setXYZ(i, direction.x, direction.y, direction.z);
        }
        updates.push(t => {
          for (let i = 0; i < trees.length; ++i) {
            responseAt(t, trees[i], sample);
            bends.setXY(i, sample.wood, sample.spray);
          }
          bends.needsUpdate = true;
        });
      }
      object.geometry.setAttribute('windBend', grove.bends);
      object.geometry.setAttribute('windBearing', grove.bearings);
    } else {
      const tree = near ? { delay: 0, phase: .12, stiffness: 1.00 } : propagation(object.matrixWorld, bearing.value);
      updates.push(t => {
        responseAt(t, tree, sample);
        bend.value[0] = sample.wood;
        bend.value[1] = sample.spray;
      });
    }
    function windMaterial(original: Material) {
      const copy = original.clone();
      copy.onBeforeCompile = original.onBeforeCompile;
      copy.customProgramCacheKey = original.customProgramCacheKey.bind(original);
      patchShader(copy, near, lean, bend, bearing, false);
      return copy;
    }
    object.material = Array.isArray(object.material) ? object.material.map(windMaterial) : windMaterial(object.material);
    const depth = new MeshDepthMaterial({depthPacking: RGBADepthPacking});
    patchShader(depth, near, lean, bend, bearing, true);
    object.customDepthMaterial = depth;
  });
  return {setTime(t: number) {for (const update of updates) update(t);}};
}
