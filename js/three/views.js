// The three animated pieces of the page: typologies, shoe cabinet, cycle.
import { Cabinet, Stage, THREE, clamp, ease } from './cabinet3d.js';

const ready = (host) => host.classList.add('is-live');

/** Doors and drawers opening one after the other, a pause, then shut. */
function breathing(cabinet, { rest = 1.4, move = 1.3, step = 0.35, hold = 2.2, most = 1 } = {}) {
  const groups = cabinet.groups, n = groups.length;
  const opened = move + step * Math.max(0, n - 1);
  const period = rest + opened + hold + opened;
  let t = 0;
  return (dt) => {
    if (!n) return;
    t = (t + dt) % period;
    groups.forEach((g, i) => {
      const up = ease((t - rest - i * step) / move);
      const down = ease((t - rest - opened - hold - i * step) / move);
      cabinet.open(g, (up - down) * most);
    });
    cabinet.pose();
  };
}

export function typologies(host) {
  const stage = new Stage(host, { turn: -0.5 });
  let current = null, turn = 0;
  return async (name) => {
    const mine = ++turn;
    const next = await Cabinet.load(name);
    if (mine !== turn) return;                       // another one was asked for
    if (current) current.dispose();
    current = next;
    stage.scene.add(next.root);
    stage.placed = false;
    const s = next.size;
    stage.frameOn(new THREE.Vector3(0, s.y / 2, 0),
      Math.hypot(s.x, s.y, s.z) / 2 * (next.groups.length ? 1.12 : 1.02));
    const open = breathing(next);
    let grow = 0;
    stage.each = (dt) => {
      grow = Math.min(1, grow + dt * 2.2);
      const k = 0.92 + 0.08 * ease(grow);
      next.root.scale.setScalar(k);
      next.root.position.set(-next.center.x * k, -(next.center.y - s.y / 2) * k, -next.center.z * k);
      open(dt);
    };
    ready(host);
  };
}

export async function shoes(host, button) {
  const cabinet = await Cabinet.load('shoe');
  const stage = new Stage(host, { turn: 0.62, tilt: 0.2 });
  stage.controls.autoRotate = false;
  stage.scene.add(cabinet.root);
  const s = cabinet.size;
  stage.frameOn(new THREE.Vector3(0, s.y / 2, 0.08), Math.hypot(s.x, s.y) / 2 * 1.04);
  const flaps = [...cabinet.groups].reverse();       // from the top
  const at = new Map(flaps.map((g) => [g, 0]));
  let want = null, t = 0;
  stage.each = (dt) => {
    t += dt;
    flaps.forEach((g, i) => {
      // By itself: one flap at a time; with the button: all or none.
      const goal = want !== null ? want
        : (Math.floor(t / 2.4) % flaps.length === i ? 1 : 0);
      const now = at.get(g);
      at.set(g, now + (goal - now) * Math.min(1, dt * 3.2));
      cabinet.open(g, at.get(g));
    });
    cabinet.pose();
  };
  if (button) {
    button.hidden = false;
    button.addEventListener('click', () => {
      want = want === 1 ? 0 : 1;
      button.textContent = want ? 'Close the flaps' : 'Open all the flaps';
    });
  }
  ready(host);
}

/** The spindle, its path and the marks it leaves. */
class Machine {
  constructor(cabinet) {
    const { machining, side } = cabinet.info;
    this.cabinet = cabinet;
    this.board = cabinet.byName.get(side);
    this.group = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0xc9ced6, metalness: 1, roughness: 0.25 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b2f36, metalness: 0.6, roughness: 0.4 });
    this.hot = new THREE.MeshStandardMaterial({
      color: 0xff5a10, emissive: 0xff4a00, emissiveIntensity: 0.9 });
    this.tool = new THREE.Group();
    const part = (r0, r1, h, y, m) => {
      const o = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, 28), m);
      o.position.y = y; o.castShadow = true; this.tool.add(o); return o;
    };
    this.bit = part(0.004, 0.004, 0.05, 0.025, steel);
    part(0.017, 0.011, 0.03, 0.062, steel);
    part(0.03, 0.03, 0.05, 0.1, dark);
    part(0.042, 0.042, 0.13, 0.19, steel);
    this.group.add(this.tool);

    // The perimeter first, as in the program, then what the model says.
    const n = new THREE.Vector3(...machining[0].n);
    const b = new THREE.Box3().setFromObject(this.board.node);
    // Taken with the board where it was built.
    const inv = this.board.node.matrix.clone().invert();
    b.applyMatrix4(cabinet.root.matrixWorld.clone().invert()).applyMatrix4(inv);
    const x = b.max.x, o = 0.006;
    const edge = [[b.min.y - o, b.min.z - o], [b.max.y + o, b.min.z - o],
      [b.max.y + o, b.max.z + o], [b.min.y - o, b.max.z + o]];
    const ops = [];
    edge.forEach(([y, z], i) => {
      const [y1, z1] = edge[(i + 1) % 4];
      ops.push({ a: new THREE.Vector3(x, y, z), b: new THREE.Vector3(x, y1, z1),
        depth: b.max.x - b.min.x, d: 0.012, kind: 'contour' });
    });
    for (const m of machining) {
      const a = new THREE.Vector3(...m.at);
      ops.push({ a, b: m.to ? new THREE.Vector3(...m.to) : a, depth: m.depth, d: m.d, kind: m.kind });
    }
    this.n = n;
    // Time: a rapid move to it, then the cut.
    let t = 0;
    ops.forEach((op, i) => {
      const from = i ? ops[i - 1].b : op.a;
      op.rapid = from.distanceTo(op.a) * 0.5;
      op.cut = op.kind === 'bore' ? 0.22 : op.a.distanceTo(op.b) * 0.8;
      op.t0 = t; t += op.rapid + op.cut;
      op.mark = this.mark(op);
      this.group.add(op.mark);
    });
    this.ops = ops; this.total = t;
  }

  mark(op) {
    let g;
    if (op.kind === 'bore') g = new THREE.TorusGeometry(op.d * 0.9 + 0.003, 0.0016, 8, 28);
    else {
      g = new THREE.BoxGeometry(1, 1, 1);
    }
    const o = new THREE.Mesh(g, this.hot);
    o.visible = false;
    return o;
  }

  /** ``k`` = how far along the program, 0..1; the board where it now lies. */
  run(k, alpha) {
    const m = this.board.node.matrix, root = this.cabinet.root.position;
    const place = (v) => v.clone().applyMatrix4(m).add(root);
    const up = new THREE.Vector3(0, 1, 0);
    const t = clamp(k) * this.total;
    this.group.visible = alpha > 0.02;
    if (!this.group.visible) return;
    let tip = null;
    this.ops.forEach((op, i) => {
      const u = (t - op.t0 - op.rapid) / op.cut;
      op.mark.visible = u > 0;
      const a = place(op.a), b = place(op.b);
      if (op.kind === 'bore') {
        op.mark.position.copy(a).addScaledVector(up, 0.002);
        op.mark.rotation.x = Math.PI / 2;
      } else if (u > 0) {
        const e = a.clone().lerp(b, clamp(u));
        const long = Math.max(a.distanceTo(e), 1e-4);
        op.mark.position.copy(a).add(e).multiplyScalar(0.5).addScaledVector(up, 0.002);
        op.mark.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0),
          b.clone().sub(a).normalize());
        op.mark.scale.set(long, 0.0016, op.kind === 'groove' ? op.d : 0.003);
      }
      const next = this.ops[i + 1];
      if (tip === null && (!next || t < next.t0)) {
        const r = op.rapid ? clamp((t - op.t0) / op.rapid) : 1;
        if (r < 1) {
          const from = place(i ? this.ops[i - 1].b : op.a);
          tip = from.lerp(a, ease(r));
          tip.y += 0.03 * Math.sin(Math.PI * r) + 0.012;
        } else {
          tip = a.clone().lerp(b, clamp(u));
          const dive = op.kind === 'bore' ? Math.sin(Math.PI * clamp(u)) : 1;
          tip.y += op.kind === 'bore' ? 0.012 - (op.depth + 0.012) * dive : -op.depth;
        }
        const w = Math.max(op.d, 0.005) / 0.008;
        this.bit.scale.set(w, 1, w);
      }
    });
    this.tool.position.copy(tip).addScaledVector(up, (1 - alpha) * 0.5);
  }
}

/** Tied to the scroll: it opens, comes apart, lies down, is machined. */
export async function cycle(host, steps) {
  const cabinet = await Cabinet.load('cycle');
  const stage = new Stage(host, { drag: false });
  stage.scene.add(cabinet.root);
  cabinet.root.updateMatrixWorld(true);
  const machine = new Machine(cabinet);
  stage.scene.add(machine.group);
  const sheet = cabinet.layFlat(3.0);
  // The side is the one that stays: inner face up, in the middle.
  const side = machine.board;
  const alone = Cabinet.lying(side, [1, 0, 0]);
  side.flat.turn = alone.turn;
  const others = cabinet.boards.map((b) => ({ b, at: b.flat.at.clone() }));
  const middle = new THREE.Vector3(cabinet.center.x, alone.thin / 2, cabinet.center.z);

  // Camera keys: at which step, where it looks, how wide, from where.
  const s = cabinet.size;
  const spot = (name, open) => {
    // Where a fitting stands with its group open that much.
    const b = cabinet.byName.get(name);
    cabinet.open(b.motion ? b.motion.group : '', open);
    cabinet.pose();
    const at = b.center.clone().applyMatrix4(b.node.matrix.clone()
      .multiply(b.base.clone().invert())).add(cabinet.root.position);
    if (b.motion) cabinet.open(b.motion.group, 0);
    return at;
  };
  const names = cabinet.boards.map((b) => b.name);
  const hinge = names.filter((n) => n.endsWith('_arm')).map((n) => spot(n, 0))
    .sort((u, v) => v.y - u.y)[0];
  const runner = names.filter((n) => /SideL.*_runner_middle$/.test(n)).map((n) => spot(n, 0.9))
    .sort((u, v) => v.y - u.y)[0];
  const half = new THREE.Vector3(0, s.y * 0.5, 0);
  const keys = [
    { p: 0.0, at: half, r: 0.92, turn: -0.62, tilt: 0.3 },
    { p: 0.75, at: half, r: 0.92, turn: -0.62, tilt: 0.3 },
    { p: 1.15, at: hinge, r: 0.17, turn: -0.42, tilt: 0.12 },
    { p: 1.45, at: hinge, r: 0.17, turn: -0.42, tilt: 0.12 },
    { p: 1.7, at: runner, r: 0.3, turn: -0.85, tilt: 0.3 },
    { p: 1.85, at: runner, r: 0.3, turn: -0.85, tilt: 0.3 },
    { p: 2.25, at: half, r: 1.35, turn: -0.75, tilt: 0.32 },
    { p: 2.85, at: half, r: 1.35, turn: -0.75, tilt: 0.32 },
    { p: 3.4, at: new THREE.Vector3(), r: Math.hypot(sheet.width, sheet.deep) / 2, turn: -0.12, tilt: 0.95 },
    { p: 3.8, at: new THREE.Vector3(), r: Math.hypot(sheet.width, sheet.deep) / 2, turn: -0.12, tilt: 0.95 },
    { p: 4.2, at: new THREE.Vector3(0, 0.06, 0), r: 0.5, turn: 0.5, tilt: 0.62 },
    { p: 9, at: new THREE.Vector3(0, 0.06, 0), r: 0.5, turn: 0.5, tilt: 0.62 },
  ];
  const mix = (a, b, t) => a + (b - a) * t;

  const progress = () => {
    // 0..5: the step in the middle of the window, and how far into it.
    const mid = window.innerHeight * 0.5;
    let p = 0;
    steps.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      if (r.top <= mid) p = i + clamp((mid - r.top) / r.height);
    });
    return p;
  };
  let p = progress(), t = 0, work = 0;
  stage.each = (dt) => {
    t += dt;
    const goal = progress();
    p += (goal - p) * Math.min(1, dt * 5);
    // Open while it is being designed; near the fittings, back and forth.
    const swing = 0.55 + 0.45 * Math.cos(t * 0.9);
    const near = ease((p - 0.95) / 0.2);
    const open = mix(ease(p / 0.4), swing, near) * (1 - ease((p - 1.88) / 0.25));
    cabinet.groups.forEach((g, i) => cabinet.open(g, near ? open
      : clamp(open * 1.25 - i * 0.06) * 0.95));
    const apart = ease((p - 2.0) / 0.45) * (1 - ease((p - 2.9) / 0.5));
    const flat = clamp((p - 2.85) / 0.65);
    const solo = ease((p - 3.85) / 0.4);
    for (const { b, at } of others) {
      if (b === side) { b.flat.at.copy(at).lerp(middle, solo); continue; }
      b.flat.at.copy(at);
      b.flat.at.y = at.y - solo * 0.4;
      b.flat.scale = b.host ? 0 : 1 - solo;
    }
    cabinet.pose(apart, flat);
    // The program runs by itself, over and over, for as long as one looks.
    work = p > 4.12 ? (work + dt) % 13 : 0;
    machine.run(work / 11, ease((p - 4.0) / 0.25));

    const i = Math.max(0, keys.findIndex((q) => q.p > p) - 1);
    const a = keys[i], b = keys[i + 1], k = ease((p - a.p) / (b.p - a.p));
    stage.turn = mix(a.turn, b.turn, k) + Math.sin(t * 0.35) * 0.09;
    stage.tilt = mix(a.tilt, b.tilt, k);
    stage.placed = false;
    // The way in and out of a detail is even to the eye in proportion.
    stage.frameOn(a.at.clone().lerp(b.at, k), a.r * (b.r / a.r) ** k);
    steps.forEach((el, n) => el.classList.toggle('is-now', n === Math.min(steps.length - 1, Math.floor(p))));
  };
  ready(host);
}
