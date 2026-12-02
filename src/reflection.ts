import { Matrix4, Mesh, Object3D, PerspectiveCamera, Plane, Scene, ShaderMaterial, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget, HalfFloatType, DepthTexture, UnsignedIntType } from 'three';

// A planar view of the actual banks and rocks, including the current branch pose.
export function shorelineReflection(renderer: WebGLRenderer, scene: Scene, lake: Mesh, disc: Object3D, water: ShaderMaterial) {
  const target = new WebGLRenderTarget(480, 270, { type: HalfFloatType, depthBuffer: true });
  target.texture.name = 'Cove · reflected shoreline';
  target.depthTexture = new DepthTexture(480, 270, UnsignedIntType);
  water.uniforms.uReflectionDepth = { value: target.depthTexture };
  water.uniforms.uHasReflectionDepth = { value: 0 };
  water.uniforms.uReflectionInverseVP = { value: new Matrix4() };
  const reflected = new PerspectiveCamera();
  const normal = new Vector3(0,1,0);
  const surface = lake.getWorldPosition(new Vector3());
  const plane = new Plane();
  const clip = new Vector4(), q = new Vector4(), gaze = new Vector3();
  const bias = new Matrix4().set(.5,0,0,.5, 0,.5,0,.5, 0,0,.5,.5, 0,0,0,1);
  water.uniforms.uReflection.value = target.texture;
  const matrix: Matrix4 = water.uniforms.uReflectionMatrix.value;
  return (camera: PerspectiveCamera) => {
    const aspect = camera.aspect;
    target.setSize(Math.min(640,Math.round(420*aspect)),Math.min(620,Math.round(640/aspect),420));
    reflected.position.copy(camera.position).sub(surface).reflect(normal).add(surface);
    camera.getWorldDirection(gaze).reflect(normal).add(reflected.position);
    reflected.up.copy(camera.up).applyQuaternion(camera.quaternion).reflect(normal);
    reflected.lookAt(gaze);
    reflected.near=camera.near; reflected.far=camera.far;
    reflected.updateMatrixWorld();
    reflected.projectionMatrix.copy(camera.projectionMatrix);
    matrix.copy(bias).multiply(reflected.projectionMatrix).multiply(reflected.matrixWorldInverse);
    // Clip submerged rock faces against the lake in the reflected camera's frame.
    plane.setFromNormalAndCoplanarPoint(normal,surface).applyMatrix4(reflected.matrixWorldInverse);
    clip.set(plane.normal.x,plane.normal.y,plane.normal.z,plane.constant);
    const proj = reflected.projectionMatrix.elements;
    q.set((Math.sign(clip.x)+proj[8])/proj[0],(Math.sign(clip.y)+proj[9])/proj[5],-1,(1+proj[10])/proj[14]);
    clip.multiplyScalar(2/clip.dot(q));
    proj[2]=clip.x;proj[6]=clip.y;proj[10]=clip.z+1-.001;proj[14]=clip.w;
    reflected.projectionMatrixInverse.copy(reflected.projectionMatrix).invert();
    // The analytic lunar lobe already represents the moon's specular return.
    lake.visible=false; disc.visible=false;
    renderer.setRenderTarget(target);
    try { renderer.render(scene,reflected); }
    finally { renderer.setRenderTarget(null); lake.visible=true; disc.visible=true; }
    water.uniforms.uReflectionInverseVP.value.multiplyMatrices(reflected.matrixWorld,reflected.projectionMatrixInverse);
    water.uniforms.uHasReflectionDepth.value=1;
    water.uniforms.uHasReflection.value=1;
  };
}
