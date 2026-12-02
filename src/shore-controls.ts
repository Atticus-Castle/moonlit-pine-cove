import { MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three';

const worldUp = new Vector3(0, 1, 0);
const clamp = MathUtils.clamp;

// Distances are metres. Dragging shifts the eye along the original shore tangent;
// a small accompanying yaw lets the eye follow the move without orbiting the cove.
export function shoreControls(camera: PerspectiveCamera, canvas: HTMLCanvasElement, toggleMotion: () => void) {
  const origin = camera.position.clone();
  const orientation = camera.quaternion.clone();
  const right = new Vector3(1, 0, 0).applyQuaternion(orientation);
  right.y = 0;
  right.normalize();
  const localX = new Vector3(1, 0, 0);
  const yaw = new Quaternion();
  const pitch = new Quaternion();
  let toSide = 0, toPitch = 0, side = 0, tilt = 0;
  let pointer: number | null = null, lastX = 0, lastY = 0;
  const keys = new Set<string>();

  function reset() { toSide = 0; toPitch = 0; keys.clear(); }
  canvas.addEventListener('pointerdown', (e) => {
    if (pointer !== null || !e.isPrimary || e.button !== 0) return;
    delete canvas.dataset.keyboard;
    canvas.focus({ preventScroll: true });
    pointer = e.pointerId; lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return;
    const span = Math.min(canvas.clientWidth, canvas.clientHeight);
    toSide = clamp(toSide - (e.clientX - lastX) * 1.48 / span, -.59, .59);
    toPitch = clamp(toPitch + (e.clientY - lastY) * .12 / span, -.025, .025);
    lastX = e.clientX; lastY = e.clientY;
  });
  canvas.addEventListener('lostpointercapture', () => { pointer = null; });
  window.addEventListener('blur', () => { keys.clear(); pointer = null; });
  window.addEventListener('keydown', (e) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    canvas.dataset.keyboard = '';
    if (e.code === 'Home') { e.preventDefault(); reset(); }
    else if (e.code === 'Space') {
      if (e.target instanceof HTMLButtonElement) return;
      e.preventDefault(); if (!e.repeat) toggleMotion();
    } else if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.code)) {
      e.preventDefault(); keys.add(e.code);
    }
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); });
  return {
    reset,
    update(dt: number) {
      toSide = clamp(toSide + (Number(keys.has('ArrowRight')) - Number(keys.has('ArrowLeft'))) * .65 * dt, -.59, .59);
      toPitch = clamp(toPitch + (Number(keys.has('ArrowUp')) - Number(keys.has('ArrowDown'))) * .055 * dt, -.025, .025);
      const gain = 1 - Math.exp(-11 * dt);
      const prevSide = side, prevTilt = tilt;
      side += (toSide - side) * gain; tilt += (toPitch - tilt) * gain;
      if (Math.abs(toSide - side) < .00003) side = toSide;
      if (Math.abs(toPitch - tilt) < .000002) tilt = toPitch;
      camera.position.copy(origin).addScaledVector(right, side);
      yaw.setFromAxisAngle(worldUp, -.047 * side);
      pitch.setFromAxisAngle(localX, tilt);
      camera.quaternion.copy(yaw).multiply(orientation).multiply(pitch);
      return side !== prevSide || tilt !== prevTilt;
    }
  };
}
