import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

const SKY_TOP = new THREE.Color(0.42, 0.62, 0.85);
const SKY_HORIZON = new THREE.Color(0.86, 0.88, 0.86);
const STORM_FOG = new THREE.Color(0.5, 0.53, 0.56);
const SUN_INTENSITY = 2.3;
const HEMI_INTENSITY = 1.1;

/** Renderer, camera, controls, lighting and sky for a square map `extent` metres across. */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private gloom = 0;

  /** Overall brightness relative to clear weather, for materials that light themselves. */
  get lightLevel(): number {
    return 1 - 0.5 * this.gloom;
  }
  readonly sunDir = new THREE.Vector3(-0.45, 0.75, -0.35).normalize();

  constructor(
    readonly canvas: HTMLCanvasElement,
    extent: number,
    centerHeight: number,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene.background = makeSkyTexture();
    this.scene.fog = new THREE.Fog(SKY_HORIZON, extent * 1.4, extent * 4);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.5, extent * 8);
    this.camera.position.set(extent * 0.42, centerHeight + extent * 0.36, extent * 0.5);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, centerHeight, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 8;
    this.controls.maxDistance = extent * 2.5;
    // Left button is for tools; right orbits, middle pans, wheel zooms.
    this.controls.mouseButtons = {
      LEFT: null as unknown as THREE.MOUSE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x6b5a45, HEMI_INTENSITY);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1dc, SUN_INTENSITY);
    this.sun.position.copy(this.sunDir).multiplyScalar(extent);
    this.sun.castShadow = true;
    const s = extent * 0.62;
    const cam = this.sun.shadow.camera;
    cam.left = -s;
    cam.right = s;
    cam.top = s;
    cam.bottom = -s;
    cam.near = 1;
    cam.far = extent * 3;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.4;
    this.scene.add(this.sun, this.sun.target);

    window.addEventListener("resize", () => this.resize());
    this.resize();
  }

  /** Darken sky and light for bad weather; `t` in [0, 1], eased toward over time. */
  setWeather(t: number, dt: number): void {
    this.gloom += (t - this.gloom) * Math.min(1, dt * 1.5);
    const g = this.gloom;
    this.sun.intensity = SUN_INTENSITY * (1 - 0.7 * g);
    this.hemi.intensity = HEMI_INTENSITY * (1 - 0.35 * g);
    this.scene.backgroundIntensity = 1 - 0.5 * g;
    (this.scene.fog as THREE.Fog).color.copy(SKY_HORIZON).lerp(STORM_FOG, g);
  }

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

function makeSkyTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, `#${SKY_TOP.getHexString()}`);
  g.addColorStop(0.75, `#${SKY_HORIZON.getHexString()}`);
  g.addColorStop(1, `#${SKY_HORIZON.getHexString()}`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
