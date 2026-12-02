import * as THREE from 'three';

/**
 * Integrate air on the segment from the eye to the first visible surface.
 * Both the lake and terrain evaluate the same smooth density profile.
 * All parameters are in the exported scene's Y-up, metre coordinate system.
 */
export const coveMistGLSL = /* glsl */ `
float coveAirColumn(vec3 origin, vec3 ray, float distanceToSurface, vec3 centre, vec3 radii) {
    vec3 eye = (origin - centre) / radii;
    vec3 dir = ray / radii;
    float a = dot(dir, dir);
    float middle = -dot(eye, dir) / a;
    vec3 closest = eye + dir * middle;
    float peak = 1.0 - dot(closest, closest);
    if (peak <= 0.0) return 0.0;
    float width = sqrt(peak / a);
    float begin = max(0.0, middle - width);
    float end = min(distanceToSurface, middle + width);
    if (end <= begin) return 0.0;
    float x = begin - middle;
    float y = end - middle;
    // Exact integral of 1-r² on the ray, clipped by the terrain/water.
    return max(0.0, (end-begin) * (peak - (a/3.0) * (x*x+x*y+y*y)));
}

vec3 applyCoveMist(vec3 radiance, vec3 eye, vec3 surface, vec3 moonDirection) {
    if (surface.z > -39.0 && eye.z > -39.0) return radiance;
    vec3 delta = surface - eye;
    float dist = length(delta);
    vec3 ray = delta / max(dist, 0.001);
    float shoreX = eye.x + ray.x * max(0.0, (-70.0-eye.z) / min(ray.z,-0.01));
    float curl = .23*sin(shoreX*.43+.65) + .12*sin(shoreX*.83-.21);
    float hollow = coveAirColumn(eye,ray,dist,vec3(8.,1.+curl,-76.),vec3(9.2,2.7,20.));
    float inlet = coveAirColumn(eye,ray,dist,vec3(30.,1.15+.62*curl,-61.),vec3(9.8,2.45,13.));
    // The ridge-to-ridge air begins behind the wooded spur. Direct rays
    // to either side of the inlet therefore retain the dark shoreline.
    float upper = coveAirColumn(eye,ray,dist,vec3(13.,14.,-142.),vec3(65.,16.,26.));
    float forwardScatter=exp(-275.*max(0.,1.-dot(ray,moonDirection)));
    vec3 air=mix(radiance,vec3(.080,.104,.135),1.-exp(-upper*(.010+.008*forwardScatter)));
    float lowerTau = hollow*.023 + inlet*.027;
    return mix(air,vec3(.061,.080,.107),1.-exp(-lowerTau));
}
`;

const grainGLSL = /* glsl */ `
float skyHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(0.1031,0.11369,0.13787));
    q += dot(q, q.yxz + 19.19);
    return fract((q.x+q.y)*q.z);
}
float skyNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 s = f*f*(3.0-2.0*f);
    return mix(mix(skyHash(i),skyHash(i+vec2(1,0)),s.x),
               mix(skyHash(i+vec2(0,1)),skyHash(i+1.0),s.x),s.y);
}
float skyFbm(vec2 p) {
    return 0.550*skyNoise(p) + 0.287*skyNoise(p*2.07+8.5) +
           0.163*skyNoise(p*4.17-13.2);
}
vec3 coveLinear(vec3 c) {
    return mix(c/12.92, pow((c+0.055)/1.055,vec3(2.4)),step(vec3(0.04045),c));
}
`;

type MoonSky = {
    moonBearing: THREE.IUniform<THREE.Vector3>;
    moonAngularRadius: THREE.IUniform<number>;
    moonHaloStrength: THREE.IUniform<number>;
};

const lunarAirGLSL = /* glsl */ `
uniform vec3 moonBearing;
uniform float moonAngularRadius, moonHaloStrength;
vec3 lunarAir(vec3 ray) {
    if (moonHaloStrength <= 0.0) return vec3(0.0);
    float separation = atan(length(cross(ray, moonBearing)), dot(ray, moonBearing));
    float d = max(separation / moonAngularRadius - 1.0, 0.0);
    return moonHaloStrength * (vec3(.040,.042,.045) * exp(-3.4*d*d)
                             + vec3(.013,.015,.019) * exp(-1.2*d));
}
`;

function makeDome(plate: THREE.Texture, origin: THREE.Vector3, moon: MoonSky): THREE.Mesh {
    // Blender exports the sky alone with its scene exposure and AgX transform.
    // The stars, the Moon and all terrain remain independently rendered meshes.
    const material = new THREE.ShaderMaterial({
        uniforms: { skyPlate: {value: plate}, ...moon },
        side: THREE.BackSide, depthTest: false, depthWrite: false, toneMapped: false,
        vertexShader: `
          varying vec3 skyDirection;
          void main() {
              skyDirection=position;
              vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.0);
              gl_Position=p.xyww;
          }`,
        fragmentShader: `
          varying vec3 skyDirection;
          uniform sampler2D skyPlate;
          ${lunarAirGLSL}
          void main() {
              vec3 d=normalize(skyDirection);
              vec2 uv=vec2(0.5+atan(d.x,-d.z)/6.283185307,0.5+asin(d.y)/3.141592654);
              gl_FragColor=vec4(texture2D(skyPlate,uv).rgb+lunarAir(d),1);
              #include <colorspace_fragment>
          }`
    });
    const dome=new THREE.Mesh(new THREE.SphereGeometry(1070,72,48),material);
    dome.name='星夜 · 山口天穹';
    dome.position.copy(origin);dome.renderOrder=-10000;dome.frustumCulled=false;
    return dome;
}

function shadeMoon(disc: THREE.Object3D, origin: THREE.Vector3,
    bearing: THREE.Vector3, separateHalo: boolean): number {
    const body = disc;
    const current = body.getWorldPosition(new THREE.Vector3());
    const distance = current.distanceTo(origin);
    const center = origin.clone().addScaledVector(bearing,distance);
    if (body.parent) body.position.copy(body.parent.worldToLocal(center.clone()));
    else body.position.copy(center);
    body.updateWorldMatrix(true,true);
    const east = bearing.clone().cross(new THREE.Vector3(0,1,0)).normalize();
    const north = east.clone().cross(bearing).normalize();
    if (separateHalo) {
        // The imported surface already contains the chosen scale. Measure it
        // after its glTF parents have been evaluated, in the anchor's units.
        const vertex = new THREE.Vector3();
        let radiusSquared = 0;
        body.traverse(part => {
            if (!(part instanceof THREE.Mesh)) return;
            const positions = part.geometry.getAttribute('position');
            for (let i = 0; i < positions.count; i++) {
                vertex.fromBufferAttribute(positions, i).applyMatrix4(part.matrixWorld);
                radiusSquared = Math.max(radiusSquared, vertex.distanceToSquared(center));
            }
        });
        const sineRadius = Math.sqrt(radiusSquared) / distance;
        if (!(sineRadius > 0 && sineRadius < 1)) throw new Error('月盘几何半径无效');
        body.traverse(part => {
            if (part instanceof THREE.Mesh) {
                const source = part.material as THREE.MeshStandardMaterial;
                if (!source.emissiveMap) throw new Error('月海贴图未包含在模型中');
                part.material = enlargedMoonMaterial(center, bearing, east, north, distance,
                    sineRadius, source.emissiveMap, source.emissiveIntensity);
                part.castShadow = part.receiveShadow = false;
            }
        });
        return Math.asin(sineRadius);
    }
    const material = new THREE.ShaderMaterial({
        uniforms: {
            center: {value:center}, lunarEast:{value:east},
            lunarNorth:{value:north}, moonBearing:{value:bearing}
        },
        toneMapped: false,
        vertexShader: /* glsl */ `
            varying vec3 lunarPoint;
            void main() {
                lunarPoint=(modelMatrix*vec4(position,1)).xyz;
                gl_Position=projectionMatrix*viewMatrix*vec4(lunarPoint,1);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 center, lunarEast, lunarNorth, moonBearing;
            varying vec3 lunarPoint;
            ${grainGLSL}
            float basin(vec2 p,vec2 c,vec2 r) {
                return 1.0-smoothstep(0.63,1.15,length((p-c)/r));
            }
            void main() {
                vec3 n=normalize(lunarPoint-center);
                vec2 uv=vec2(dot(n,lunarEast),dot(n,lunarNorth));
                vec2 p=uv+0.18*vec2(skyFbm(uv*7.0)-0.5,skyFbm(uv*7.8+3.7)-0.5);
                float maria=basin(p,vec2(-.31,.33),vec2(.38,.247))*.89
                           +basin(p,vec2(.12,.46),vec2(.25,.27))*.70
                           +basin(p,vec2(.40,.12),vec2(.21,.24))*.80
                           +basin(p,vec2(-.22,-.20),vec2(.21,.16))*.64;
                float highlands=skyFbm(uv*5.7+vec2(n.z*1.6,6.43));
                float fine=skyNoise(uv*40.0+3.7)-.5;
                float light=.78+1.48*(highlands-.50) + .09*fine - .77*maria;
                light-=.16*pow(1.0-clamp(dot(n,-moonBearing),0.0,1.0),2.0);
                vec3 col=mix(vec3(.799,.791,.781),vec3(.924,.915,.901),clamp(light,0.0,1.0));
                gl_FragColor=vec4(coveLinear(col),1);
                #include <colorspace_fragment>
            }
        `,
    });
    body.traverse(object => {
        if (object instanceof THREE.Mesh) {
            object.material = material;
            object.castShadow = object.receiveShadow = false;
        }
    });
    return 0;
}

function enlargedMoonMaterial(center: THREE.Vector3, bearing: THREE.Vector3, east: THREE.Vector3,
    north: THREE.Vector3, distance: number, sineRadius: number, maria: THREE.Texture,
    emission: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            center: {value: center}, moonBearing: {value: bearing}, lunarEast: {value: east},
            lunarNorth: {value: north}, lunarDistance: {value: distance}, sineRadius: {value: sineRadius},
            maria: {value: maria}, emission: {value: emission}
        },
        transparent: true, depthWrite: false, toneMapped: true,
        vertexShader: /* glsl */ `
            uniform vec3 center, moonBearing;
            uniform float lunarDistance;
            varying vec3 rayToMoon;
            void main() {
                vec3 offset = (modelMatrix * vec4(position, 1)).xyz - center;
                // Overscan supplies fragments on both sides of the analytic limb.
                // Drop eye translation, so the disk and the optical halo share a bearing.
                rayToMoon = moonBearing + offset * (1.14 / lunarDistance);
                gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * rayToMoon * lunarDistance, 1);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 lunarEast, lunarNorth;
            uniform float sineRadius, emission;
            uniform sampler2D maria;
            varying vec3 rayToMoon;
            void main() {
                vec3 ray = normalize(rayToMoon);
                vec2 uv = vec2(dot(ray,lunarEast), dot(ray,lunarNorth)) / sineRadius;
                float radius = length(uv);
                float pixelWidth = max(length(vec2(dFdx(radius), dFdy(radius))), .0001);
                float coverage = clamp(.5 + (1.0 - radius) / pixelWidth, 0., 1.);
                if (coverage <= 0.) discard;

                // This is the packed, orthographically projected Blender emission map.
                // glTF images have their origin at top left. The analytic coordinates keep
                // the authored albedo attached to the anti-aliased disk.
                vec3 albedo = texture2D(maria, vec2(.5+.5*uv.x, .5-.5*uv.y)).rgb;
                gl_FragColor = vec4(albedo * emission, coverage);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `
    });
}

function installStars(scene: THREE.Scene, root: THREE.Object3D, sky: THREE.Texture, moon: MoonSky) {
    const field = root.getObjectByName('Stars');
    if (!field || typeof field.userData.stellarCatalogue !== 'string') return;
    // Blender stores exact quantized celestial bearings independently of the
    // small fallback emissive meshes that a generic glTF viewer displays.
    const bytes = Uint8Array.from(atob(field.userData.stellarCatalogue), c => c.charCodeAt(0));
    if (bytes.length % 7) throw new Error('星表记录长度错误');
    const data = new DataView(bytes.buffer);
    const count = bytes.length/7;
    const bearings = new Float32Array(3*count), photometry = new Float32Array(3*count);
    for (let i=0;i<count;i++) {
        const k=i*7;
        const az=(data.getUint16(k,true)/65535-.5)*2*Math.PI;
        const alt=data.getUint16(k+2,true)*Math.PI/(2*65535);
        bearings.set([Math.cos(alt)*Math.sin(az),Math.sin(alt),-Math.cos(alt)*Math.cos(az)],3*i);
        const flags=data.getUint8(k+6);
        photometry.set([data.getUint16(k+4,true)/30000,flags & 1,(flags >> 1) & 1],3*i);
    }
    field.visible=false;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex([0,1,2,0,2,3]);
    geometry.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3));
    geometry.setAttribute('bearing',new THREE.InstancedBufferAttribute(bearings,3));
    geometry.setAttribute('photometry',new THREE.InstancedBufferAttribute(photometry,3));
    geometry.instanceCount=count;
    const size=new THREE.Vector2(1600,900);
    const celestialRotation = new THREE.Matrix3();
    const transform = new THREE.Matrix4();
    const pole = new THREE.Vector3().fromArray(field.userData.celestialPoleYUp ?? [.43,.67,.605]).normalize();
    const speed = THREE.MathUtils.degToRad(field.userData.starDriftDegPerSecond ?? .0058);
    const material=new THREE.ShaderMaterial({
        uniforms:{celestialRotation:{value:celestialRotation},frameSize:{value:size},skyPlate:{value:sky},...moon},
        depthWrite:false,depthTest:true,depthFunc:THREE.LessEqualDepth,toneMapped:false,
        blending:THREE.AdditiveBlending,
        vertexShader:`
            attribute vec3 bearing, photometry;
            uniform vec2 frameSize;
            uniform mat3 celestialRotation;
            varying vec2 offset;
            varying vec3 flux;
            varying vec3 direction;
            void main() {
                direction=celestialRotation*bearing;
                flux=photometry;
                // Translating the observer leaves the direction at infinity fixed.
                vec4 clip=projectionMatrix*vec4(mat3(viewMatrix)*direction,1.0);
                offset=position.xy*mix(2.9,6.9,flux.z);
                clip.xy+=2.0*offset/frameSize*clip.w;
                gl_Position=clip.xyww;
            }`,
        fragmentShader:`
            uniform sampler2D skyPlate;
            ${lunarAirGLSL}
            varying vec2 offset;
            varying vec3 flux, direction;
            vec3 toDisplay(vec3 c) {
                return mix(12.92*c,1.055*pow(c,vec3(1.0/2.4))-.055,step(.0031308,c));
            }
            void main() {
                vec3 d=normalize(direction);
                vec2 uv=vec2(.5+atan(d.x,-d.z)/6.283185307,.5+asin(d.y)/3.141592654);
                vec3 background=texture2D(skyPlate,uv).rgb+lunarAir(d);
                float sky=dot(background,vec3(.2126,.7152,.0722));
                float air=exp(-.055/(.017+max(0.,d.y)));
                float sep2=2.*max(0.,1.-dot(d,moonBearing));
                float lunar=1.-.64*exp(-sep2/(.069*.069));
                float contrast=1./(1.+pow(sky/.13,1.75));
                // Convolve the optical core with the current pixel footprint.
                // The response stays integrated as its centre moves between pixels.
                float sigma=.59+.17*sqrt(flux.x);
                vec2 dx=dFdx(offset),dy=dFdy(offset);
                float variance=sigma*sigma+(dot(dx,dx)+dot(dy,dy))/24.;
                float r2=dot(offset,offset);
                float optical=exp(-.5*r2/variance)*sigma*sigma/variance;
                optical+=flux.z*.048*exp(-.5*r2/(2.05*2.05));
                vec3 tint=mix(vec3(.81,.906,1),vec3(1,.875,.714),flux.y);
                vec3 signal=tint*flux.x*optical*air*lunar*contrast;
                // The framebuffer contains display-encoded sky. Add just
                // the display increment corresponding to the linear flux.
                gl_FragColor=vec4(toDisplay(background+signal)-toDisplay(background),1);
            }`
    });
    const stars=new THREE.Mesh(geometry,material);
    // Render before scene solids, so the moon, rock and individual needles
    // overwrite any celestial source along the same sightline.
    stars.frustumCulled=false;
    stars.renderOrder=-9999;
    stars.name='星野 · 天球周日运动';
    stars.onBeforeRender=renderer => {renderer.getSize(size);};
    scene.add(stars);
    return (seconds: number) => {
        celestialRotation.setFromMatrix4(transform.makeRotationAxis(pole, speed * seconds));
    };
}

function installGroundMist(root: THREE.Object3D, bearing: THREE.Vector3): void {
    const changed = new Set<THREE.Material>();
    root.traverse(object => {
        if (!(object instanceof THREE.Mesh) || object.name==='LakeSurface') return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
            if (!(material instanceof THREE.MeshStandardMaterial) || changed.has(material)) continue;
            changed.add(material);
            const previous = material.onBeforeCompile;
            const cacheKey = material.customProgramCacheKey();
            material.onBeforeCompile = function(shader,renderer) {
                previous.call(this,shader,renderer);
                shader.vertexShader='varying vec3 coveAirPosition;\n'+shader.vertexShader;
                shader.vertexShader=shader.vertexShader.replace('#include <project_vertex>', `
                    #include <project_vertex>
                    vec4 airVertex=vec4(transformed,1);
                    #ifdef USE_BATCHING
                    airVertex=batchingMatrix*airVertex;
                    #endif
                    #ifdef USE_INSTANCING
                    airVertex=instanceMatrix*airVertex;
                    #endif
                    coveAirPosition=(modelMatrix*airVertex).xyz;
                `);
                shader.uniforms.coveMoonBearing={value:bearing};
                shader.fragmentShader='varying vec3 coveAirPosition; uniform vec3 coveMoonBearing;\n'+coveMistGLSL+shader.fragmentShader;
                shader.fragmentShader=shader.fragmentShader.replace('#include <tonemapping_fragment>', `
                    gl_FragColor.rgb=applyCoveMist(gl_FragColor.rgb,cameraPosition,coveAirPosition,coveMoonBearing);
                    #include <tonemapping_fragment>
                `);
            };
            material.customProgramCacheKey = () => cacheKey+'|localized-cove-mist-v1';
            material.needsUpdate=true;
        }
    });
}

export async function installAtmosphere(scene: THREE.Scene, moonDirection: THREE.Vector3,
    moonAnchor: THREE.Vector3, moonDisc: THREE.Object3D, staticRoot: THREE.Object3D) {
    const direction = moonDirection.clone().normalize();
    const settings = staticRoot.getObjectByName('MoonAnchor')?.userData;
    const separateHalo = typeof settings?.moonSizeMultiplier === 'number';
    const plate = await new THREE.TextureLoader().loadAsync(import.meta.env.BASE_URL + 'cove-moonless-sky.jpg');
    plate.colorSpace=THREE.SRGBColorSpace;
    plate.wrapS=THREE.RepeatWrapping;
    const angularRadius = shadeMoon(moonDisc,moonAnchor,direction,separateHalo);
    const testWithoutHalo = new URLSearchParams(location.search).get('moonHalo') === '0';
    const moonSky: MoonSky = {
        moonBearing: {value: direction},
        moonAngularRadius: {value: angularRadius},
        moonHaloStrength: {value: separateHalo && !testWithoutHalo ? (settings.moonHaloStrength ?? 1) : 0}
    };
    scene.add(makeDome(plate,moonAnchor,moonSky));
    const turnFirmament = installStars(scene,staticRoot,plate,moonSky);
    installGroundMist(staticRoot,direction);
    return turnFirmament;
}
