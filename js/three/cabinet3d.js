// The cabinets of the page in 3D: real models exported by Cabinet Designer,
// one node per board, plus a small JSON that says how each board moves.
import * as THREE from './vendor/three.module.min.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';

const BASE = new URL('../../assets/models/', import.meta.url).href;
const loader = new GLTFLoader();
const cache = new Map();
const ONE = new THREE.Vector3(1, 1, 1);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };

/** A value at ``k`` (0..1) of a list of samples. */
function between(list, k) {
  const x = clamp(k) * (list.length - 1), i = Math.min(Math.floor(x), list.length - 2);
  return list[i] + (list[i + 1] - list[i]) * (x - i);
}

function fetchModel(name) {
  if (!cache.has(name)) {
    cache.set(name, Promise.all([
      loader.loadAsync(`${BASE}${name}.glb`),
      fetch(`${BASE}${name}.json`).then((r) => {
        if (!r.ok) throw new Error(`${name}.json: ${r.status}`);
        return r.json();
      }),
    ]).catch((e) => { cache.delete(name); throw e; }));
  }
  return cache.get(name);
}

/** A cabinet made of boards that open, come apart and lie down. */
export class Cabinet {
  static async load(name) {
    const [gltf, info] = await fetchModel(name);
    return new Cabinet(gltf.scene.clone(true), info);
  }

  constructor(scene, info) {
    this.info = info;
    this.root = new THREE.Group();
    this.boards = [];
    const box = new THREE.Box3().setFromObject(scene);
    this.center = box.getCenter(new THREE.Vector3());
    this.size = box.getSize(new THREE.Vector3());
    const motions = new Map(info.motions.map((m) => [m.panel, m]));
    [...scene.children].forEach((node) => {
      const own = new THREE.Box3().setFromObject(node);
      const name = node.name;
      const motion = motions.get(name) || motions.get(info.hosts[name]);
      node.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; o.material.envMapIntensity = o.material.metalness > 0.5 ? 1 : 0.8; } });
      node.updateMatrix();
      node.matrixAutoUpdate = false;
      this.boards.push({
        node, name, motion,
        base: node.matrix.clone(),
        host: info.hosts[name],
        center: own.getCenter(new THREE.Vector3()),
        size: own.getSize(new THREE.Vector3()),
        open: 0,
      });
      this.root.add(node);
    });
    // Standing on the floor, centred.
    this.root.position.set(-this.center.x, -box.min.y, -this.center.z);
    this.byName = new Map(this.boards.map((b) => [b.name, b]));
    this.groups = [...new Set(info.motions.map((m) => m.group))];
    this.opening = new Map(this.groups.map((g) => [g, 0]));
    this.pose();
  }

  /** How far a group stands open, 0..1. */
  open(group, k) { this.opening.set(group, k); }

  motionMatrix(board, out) {
    const m = board.motion;
    const k = m ? this.opening.get(m.group) || 0 : 0;
    if (!k) return out.identity();
    if (m.kind === 'slide') {
      const s = m.travel * k;
      return out.makeTranslation(m.way[0] * s, m.way[1] * s, m.way[2] * s);
    }
    // A hinge is a linkage: the poses of its links, and the shift it gives
    // its door, were worked out by the program at regular openings.
    const angle = m.angles ? between(m.angles, k)
      : m.sign * THREE.MathUtils.degToRad(m.deg) * k;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...m.axis), angle);
    const p = new THREE.Vector3(...m.pivot);
    const at = p.clone().sub(p.clone().applyQuaternion(q));
    if (m.shift) at.add(new THREE.Vector3(...[0, 1, 2].map((i) => between(m.shift.map((v) => v[i]), k))));
    return out.compose(at, q, ONE);
  }

  /**
   * @param {number} apart  0 = built, 1 = every board away from the others
   * @param {number} flat   0..1 towards the places given by layFlat()
   */
  pose(apart = 0, flat = 0) {
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(),
      s = new THREE.Vector3(), c = new THREE.Vector3();
    for (const b of this.boards) {
      this.motionMatrix(b, m);
      m.decompose(p, q, s);
      // Where the centre of the board is, then everything is about it.
      c.copy(b.center).applyMatrix4(m);
      const from = b.host ? this.byName.get(b.host).center : b.center;
      if (apart) {
        c.x += (from.x - this.center.x) * 0.75 * apart;
        c.y += (from.y - this.center.y) * 0.8 * apart;
        c.z += (from.z - this.center.z) * 1.5 * apart;
      }
      if (flat && b.flat) {
        const t = ease(flat * 1.5 - 0.5 * b.flat.wait);
        c.lerp(b.flat.at, t);
        q.slerp(b.flat.turn, t);
        s.setScalar(1 + (b.flat.scale - 1) * t);
      } else s.setScalar(1);
      m.compose(c.clone().sub(b.center.clone().multiply(s).applyQuaternion(q)), q, s);
      b.node.matrix.multiplyMatrices(m, b.base);
      b.node.visible = s.x > 0.01;
      b.node.matrixWorldNeedsUpdate = true;
    }
  }

  /** The turn that lays a board on its back, long side along X. */
  static lying(board, up) {
    const v = [board.size.x, board.size.y, board.size.z];
    const axes = [0, 1, 2].sort((a, b) => v[a] - v[b]);      // thin, short, long
    const unit = (i, k = 1) => new THREE.Vector3().setComponent(i, k);
    const y = up ? new THREE.Vector3(...up) : unit(axes[0]);
    const x = unit(axes[2]);
    const z = new THREE.Vector3().crossVectors(x, y);
    const basis = new THREE.Matrix4().makeBasis(x, y, z).transpose();
    return {
      turn: new THREE.Quaternion().setFromRotationMatrix(basis),
      long: v[axes[2]], short: v[axes[1]], thin: v[axes[0]],
    };
  }

  /** Places for every board side by side on the floor, in rows. */
  layFlat(width, gap = 0.05) {
    const list = this.boards.filter((b) => !b.host).map((b) => ({ b, ...Cabinet.lying(b) }))
      .sort((a, b) => b.short - a.short || b.long - a.long);
    const rows = [];
    for (const it of list) {
      let row = rows.find((r) => r.used + it.long + gap <= width);
      if (!row) rows.push(row = { used: 0, deep: it.short, items: [] });
      it.x = row.used; row.used += it.long + gap; row.items.push(it);
    }
    const deep = rows.reduce((a, r) => a + r.deep + gap, -gap);
    let z = -deep / 2, n = 0;
    for (const r of rows) {
      const shift = -(r.used - gap) / 2;
      for (const it of r.items) {
        it.b.flat = {
          at: new THREE.Vector3(shift + it.x + it.long / 2 + this.center.x,
            it.thin / 2, z + it.short / 2 + this.center.z),
          turn: it.turn, scale: 1, wait: n++ / list.length,
        };
      }
      z += r.deep + gap;
    }
    for (const b of this.boards) {
      if (!b.host) continue;
      // Its own place: sharing the vector would move the board with it.
      const { at, turn, wait } = this.byName.get(b.host).flat;
      b.flat = { at: at.clone(), turn, wait, scale: 0 };
    }
    return { width: Math.max(...rows.map((r) => r.used - gap)), deep };
  }

  dispose() { this.root.removeFromParent(); }
}

/** A canvas with light, a floor that takes the shadow, and a camera. */
export class Stage {
  constructor(host, { spin = true, drag = true, fov = 30, tilt = 0.32, turn = -0.55 } = {}) {
    this.host = host;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.toneMapping = THREE.LinearToneMapping;
    r.toneMappingExposure = 0.82;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.domElement.className = 'cab3d-canvas';
    r.domElement.setAttribute('aria-hidden', 'true');
    host.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(r);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(r), 0.04).texture;
    pmrem.dispose();
    this.sun = new THREE.DirectionalLight(0xfff1df, 2.8);
    this.sun.position.set(2.6, 4.5, 3.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 5;
    this.sun.shadow.normalBias = 0.012;
    this.scene.add(this.sun);
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40),
      new THREE.ShadowMaterial({ opacity: 0.4 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.002;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    this.camera = new THREE.PerspectiveCamera(fov, 1, 0.05, 60);
    this.spin = spin; this.tilt = tilt; this.turn = turn;
    this.look = new THREE.Vector3(); this.reach = 1;
    if (drag) {
      const c = this.controls = new OrbitControls(this.camera, r.domElement);
      c.enableZoom = false; c.enablePan = false; c.enableDamping = true;
      c.maxPolarAngle = Math.PI * 0.52; c.minPolarAngle = 0.25;
      c.autoRotate = spin; c.autoRotateSpeed = 1.1;
      r.domElement.style.touchAction = 'pan-y';
    }
    this.each = null; this.running = false; this.last = 0;
    this.frame = this.frame.bind(this);
    this.resize = this.resize.bind(this);
    new ResizeObserver(this.resize).observe(host);
    // Nothing is drawn while nobody is looking.
    this.seen = false;
    new IntersectionObserver((e) => { this.seen = e[e.length - 1].isIntersecting; this.wake(); })
      .observe(host);
    document.addEventListener('visibilitychange', () => this.wake());
    this.resize();
  }

  wake() {
    const go = this.seen && !document.hidden;
    if (go && !this.running) { this.running = true; this.last = 0; requestAnimationFrame(this.frame); }
    if (!go) this.running = false;
  }

  frame(now) {
    if (!this.running) return;
    const dt = this.last ? Math.min((now - this.last) / 1000, 0.05) : 0;
    this.last = now;
    if (this.each) this.each(dt);
    if (this.controls) this.controls.update(dt);
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(this.frame);
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.framed) this.frameOn(...this.framed);
  }

  /** Stand far enough to see a ball of radius ``r`` around ``at``. */
  frameOn(at, r) {
    this.framed = [at, r];
    const half = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const side = Math.atan(Math.tan(half) * this.camera.aspect);
    const far = r / Math.sin(Math.min(half, side));
    const from = this.controls
      ? this.camera.position.clone().sub(this.controls.target) : new THREE.Vector3();
    if (from.lengthSq() < 1e-6 || !this.placed) {
      from.set(Math.sin(this.turn) * Math.cos(this.tilt), Math.sin(this.tilt),
        Math.cos(this.turn) * Math.cos(this.tilt));
      this.placed = true;
    }
    this.camera.position.copy(at).add(from.setLength(far));
    if (this.controls) this.controls.target.copy(at);
    this.camera.lookAt(at);
    this.shade(r);
  }

  shade(r) {
    const s = this.sun.shadow.camera;
    r = Math.max(r, 1.1);           // near a detail, the shadow of the whole
    s.left = s.bottom = -r * 1.5; s.right = s.top = r * 1.5;
    s.near = 0.1; s.far = 16;
    s.updateProjectionMatrix();
  }
}

export { THREE, clamp };
