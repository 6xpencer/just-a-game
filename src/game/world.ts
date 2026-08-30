/**
 * Open-world desert combat zone.
 * - Permanent mid-day sun (no night cycle)
 * - Procedural canvas textures (no external assets)
 * - AABB colliders shared by player / enemies / bullet raycasts
 */
import * as THREE from 'three';

export interface BoxCollider {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface RayHit {
  dist: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

const WORLD_HALF = 118; // playable half-extent
const BOUND = 124; // wall position

function makeCanvasTexture(
  size: number,
  paint: (ctx: CanvasRenderingContext2D, s: number) => void,
  repeat = 1
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  paint(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function paintSand(ctx: CanvasRenderingContext2D, s: number) {
  ctx.fillStyle = '#b3946a';
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < 2600; i++) {
    const v = Math.random();
    const l = 56 + v * 24;
    ctx.fillStyle = `hsl(${32 + Math.random() * 10},${26 + Math.random() * 18}%,${l}%)`;
    const r = 1 + Math.random() * 3.4;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.arc(Math.random() * s, Math.random() * s, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // faint track lines
  ctx.strokeStyle = 'rgba(120,100,70,0.25)';
  ctx.lineWidth = 5;
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.moveTo(Math.random() * s, 0);
    ctx.bezierCurveTo(Math.random() * s, s * 0.4, Math.random() * s, s * 0.7, Math.random() * s, s);
    ctx.stroke();
  }
}

function paintConcrete(ctx: CanvasRenderingContext2D, s: number) {
  ctx.fillStyle = '#a9a398';
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < 1600; i++) {
    const l = 55 + Math.random() * 22;
    ctx.fillStyle = `hsl(${30 + Math.random() * 14},${6 + Math.random() * 8}%,${l}%)`;
    ctx.globalAlpha = 0.42;
    ctx.fillRect(Math.random() * s, Math.random() * s, 2 + Math.random() * 7, 2 + Math.random() * 7);
  }
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = '#5f5a50';
  for (let i = 0; i < 26; i++) {
    // water stains / grime
    const x = Math.random() * s;
    ctx.fillRect(x, 0, 3 + Math.random() * 9, s * (0.3 + Math.random() * 0.6));
  }
  ctx.globalAlpha = 1;
}

function paintMetal(ctx: CanvasRenderingContext2D, s: number) {
  ctx.fillStyle = '#7d7466';
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `hsl(${28 + Math.random() * 16},${16 + Math.random() * 14}%,${48 + Math.random() * 20}%)`;
    ctx.fillRect(0, (i * s) / 40, s, 3);
  }
  for (let i = 0; i < 300; i++) {
    ctx.fillStyle = `rgba(90,60,35,${Math.random() * 0.4})`;
    ctx.beginPath();
    ctx.arc(Math.random() * s, Math.random() * s, 1 + Math.random() * 5, 0, Math.PI * 2);
    ctx.fill();
  }
}

export class World {
  readonly scene: THREE.Scene;
  readonly colliders: BoxCollider[] = [];
  readonly spawnPoints: THREE.Vector3[] = [];
  /** Precomputed hide/cover spots hugging every obstacle (bot AI + patrols). */
  readonly coverPoints: THREE.Vector3[] = [];
  readonly playerStart = new THREE.Vector3(0, 0, 96);
  readonly half = WORLD_HALF;
  private sun: THREE.DirectionalLight;
  private clouds: THREE.Mesh[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.sun = new THREE.DirectionalLight(0xfff2dd, 2.9);
    this.setupSkyAndLight();
    this.buildGround();
    this.buildPerimeter();
    this.buildCentralCompound();
    this.buildOutposts();
    this.buildScatterProps();
    this.buildTreeLine();
    this.buildDistantHills();
    this.collectSpawnPoints();
    this.collectCoverPoints();
  }

  /** Sample standing spots around every solid obstacle — bots use these to
   *  take cover, peek out to fire, and patrol between positions. */
  private collectCoverPoints() {
    const OFF = 0.95; // standoff from the box face
    for (const c of this.colliders) {
      if (c.maxY < 0.8) continue; // too low to hide behind
      if (c.minY > 2.2) continue; // overhead only
      const w = c.maxX - c.minX;
      const d = c.maxZ - c.minZ;
      const cx = (c.minX + c.maxX) / 2;
      const cz = (c.minZ + c.maxZ) / 2;
      // two points per side (quarter positions) for big boxes, one for small
      const sides: Array<[number, number, number, number]> = [
        [c.minX - OFF, cz - d / 4, c.minX - OFF, cz + d / 4], // -X face
        [c.maxX + OFF, cz - d / 4, c.maxX + OFF, cz + d / 4], // +X face
        [cx - w / 4, c.minZ - OFF, cx + w / 4, c.minZ - OFF], // -Z face
        [cx - w / 4, c.maxZ + OFF, cx + w / 4, c.maxZ + OFF], // +Z face
      ];
      for (const [x1, z1, x2, z2] of sides) {
        for (const [x, z] of w > 2.5 || d > 2.5 ? [[x1, z1], [x2, z2]] : [[(x1 + x2) / 2, (z1 + z2) / 2]]) {
          if (Math.abs(x) < WORLD_HALF - 1 && Math.abs(z) < WORLD_HALF - 1) {
            this.coverPoints.push(new THREE.Vector3(x, 0, z));
          }
        }
      }
    }
  }

  /**
   * Find a nearby spot that breaks line of sight to the threat (cover).
   * Body-height rays count: hiding behind a low wall with the head peeking
   * over is exactly how players use jersey barriers. Pass threatEye = null
   * to just grab a patrol spot near `near`.
   */
  findCoverPoint(near: THREE.Vector3, threatEye: THREE.Vector3 | null, maxDist = 20): THREE.Vector3 | null {
    let best: THREE.Vector3 | null = null;
    let bestScore = -Infinity;
    let checked = 0;
    for (const p of this.coverPoints) {
      const dx = p.x - near.x;
      const dz = p.z - near.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > maxDist * maxDist) continue;
      if (++checked > 260) break;
      let score = -Math.sqrt(d2); // prefer close spots
      if (threatEye) {
        const body = new THREE.Vector3(p.x, 0.7, p.z);
        const head = new THREE.Vector3(p.x, 1.4, p.z);
        const bodyBlocked = !this.hasLOS(threatEye, body);
        if (!bodyBlocked) continue; // fully exposed — not cover
        if (this.hasLOS(threatEye, head)) {
          score += 1; // low cover: body hidden, can fire over the top
        } else {
          score += 4; // full cover: head hidden too (hard peek)
        }
        const toThreat = Math.hypot(threatEye.x - p.x, threatEye.z - p.z);
        if (toThreat < 5) continue; // too close to the threat
      }
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
    // small jitter so multiple bots don't stack on the same spot
    if (best) {
      best = new THREE.Vector3(
        best.x + (Math.random() - 0.5) * 0.7,
        0,
        best.z + (Math.random() - 0.5) * 0.7
      );
    }
    return best;
  }

  // ------------------------------------------------------------------ light

  private setupSkyAndLight() {
    const skyColor = new THREE.Color('#b9cfe0'); // hazy desert midday
    this.scene.background = skyColor;
    this.scene.fog = new THREE.Fog('#c9c2ad', 70, 235);

    this.sun.position.set(60, 95, 35);
    this.sun.castShadow = true;
    this.sun.intensity = 2.35;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 260;
    const s = 85;
    this.sun.shadow.camera.left = -s;
    this.sun.shadow.camera.right = s;
    this.sun.shadow.camera.top = s;
    this.sun.shadow.camera.bottom = -s;
    this.sun.shadow.bias = -0.00035;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    const hemi = new THREE.HemisphereLight(0xcfe4f2, 0xa08662, 0.55);
    this.scene.add(hemi);
    const amb = new THREE.AmbientLight(0xffffff, 0.12);
    this.scene.add(amb);

    // a few drifting cumulus (keeps the all-day sky alive)
    const cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      fog: false,
    });
    for (let i = 0; i < 10; i++) {
      const g = new THREE.Group();
      const puffs = 3 + Math.floor(Math.random() * 3);
      for (let p = 0; p < puffs; p++) {
        const r = 7 + Math.random() * 9;
        const m = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), cloudMat);
        m.position.set(p * r * 0.9 - puffs * r * 0.4, Math.random() * 3, Math.random() * 6 - 3);
        m.scale.y = 0.45;
        g.add(m);
      }
      g.position.set(Math.random() * 280 - 140, 62 + Math.random() * 26, Math.random() * 280 - 140);
      this.scene.add(g);
      g.traverse((o) => {
        if (o instanceof THREE.Mesh) this.clouds.push(o);
      });
    }
  }

  // ----------------------------------------------------------------- ground

  private buildGround() {
    const tex = makeCanvasTexture(512, paintSand, 26);
    const geo = new THREE.PlaneGeometry(300, 300);
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.96, metalness: 0 });
    const ground = new THREE.Mesh(geo, mat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // dirt road crossing the map (slightly darker strip)
    const roadTex = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#9c8a68';
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 700; i++) {
        ctx.fillStyle = `hsl(${30 + Math.random() * 12},${20 + Math.random() * 15}%,${58 + Math.random() * 18}%)`;
        ctx.fillRect(Math.random() * s, Math.random() * s, 3, 2);
      }
    }, 1);
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 240),
      new THREE.MeshStandardMaterial({ map: roadTex, roughness: 1 })
    );
    road.rotation.x = -Math.PI / 2;
    road.position.set(-18, 0.02, 0);
    road.receiveShadow = true;
    this.scene.add(road);

    const road2 = road.clone();
    road2.rotation.z = Math.PI / 2;
    road2.position.set(0, 0.02, 14);
    this.scene.add(road2);
  }

  private addBox(
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    opts: { collide?: boolean; ry?: number; shadow?: boolean } = {}
  ) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y + h / 2, z);
    if (opts.ry) m.rotation.y = opts.ry;
    m.castShadow = opts.shadow !== false;
    m.receiveShadow = true;
    this.scene.add(m);
    if (opts.collide !== false && Math.abs(opts.ry ?? 0) < 0.01) {
      this.colliders.push({
        minX: x - w / 2,
        maxX: x + w / 2,
        minY: y,
        maxY: y + h,
        minZ: z - d / 2,
        maxZ: z + d / 2,
      });
    }
    return m;
  }

  // ------------------------------------------------------------- perimeter

  private buildPerimeter() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x8f8a7c, roughness: 0.95 });
    const h = 6;
    this.addBox(BOUND * 2, h, 2, 0, 0, -BOUND, mat);
    this.addBox(BOUND * 2, h, 2, 0, 0, BOUND, mat);
    this.addBox(2, h, BOUND * 2, -BOUND, 0, 0, mat);
    this.addBox(2, h, BOUND * 2, BOUND, 0, 0, mat);
    // watch towers on 2 corners
    this.buildWatchtower(BOUND - 12, -BOUND + 12);
    this.buildWatchtower(-BOUND + 12, BOUND - 12);
  }

  private buildWatchtower(x: number, z: number) {
    const leg = new THREE.MeshStandardMaterial({ color: 0x6b5f4c, roughness: 0.9 });
    const cab = new THREE.MeshStandardMaterial({ map: makeCanvasTexture(256, paintConcrete), roughness: 0.9 });
    for (const [dx, dz] of [
      [-1.4, -1.4],
      [1.4, -1.4],
      [-1.4, 1.4],
      [1.4, 1.4],
    ]) {
      this.addBox(0.35, 7, 0.35, x + dx, 0, z + dz, leg);
    }
    this.addBox(4.4, 0.4, 4.4, x, 7, z, cab);
    this.addBox(4.4, 1.1, 0.25, x, 7.4, z - 2.1, cab);
    this.addBox(4.4, 1.1, 0.25, x, 7.4, z + 2.1, cab);
    this.addBox(0.25, 1.1, 4.4, x - 2.1, 7.4, z, cab);
    this.addBox(0.25, 1.1, 4.4, x + 2.1, 7.4, z, cab);
    this.addBox(5, 0.3, 5, x, 8.5, z, leg, { collide: false });
  }

  // ------------------------------------------------------- central compound

  private buildCentralCompound() {
    const concrete = new THREE.MeshStandardMaterial({ map: makeCanvasTexture(256, paintConcrete, 2), roughness: 0.92 });
    const concrete2 = new THREE.MeshStandardMaterial({ map: makeCanvasTexture(256, paintConcrete, 3), roughness: 0.92, color: 0xcfc6b2 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2c2c30, roughness: 0.6, metalness: 0.2 });
    const roof = new THREE.MeshStandardMaterial({ color: 0x6e6a60, roughness: 0.9 });
    const metal = new THREE.MeshStandardMaterial({ map: makeCanvasTexture(256, paintMetal, 1), roughness: 0.55, metalness: 0.45 });

    // --- Building A (2-story HQ at center-north)
    this.addBox(18, 7, 12, -6, 0, -30, concrete2);
    this.addBox(19, 0.5, 13, -6, 7, -30, roof);
    this.addBox(18, 5, 12, -6, 7.5, -30, concrete); // second floor
    this.addBox(19, 0.5, 13, -6, 12.5, -30, roof);
    // windows (non-collide dark planes)
    for (const wz of [-30]) {
      for (const wx of [-13, -9, -3, 1]) {
        const win = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.4), dark);
        win.position.set(wx, 3.4, wz + 6.05);
        this.scene.add(win);
        const win2 = win.clone();
        win2.position.y = 10;
        this.scene.add(win2);
      }
    }
    // doorway notch illusion: dark plane on south wall
    const door = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 3), dark);
    door.position.set(-6, 1.5, -23.93);
    this.scene.add(door);

    // --- Building B (warehouse, east)
    this.addBox(14, 8, 22, 52, 0, 8, metal);
    this.addBox(15, 0.8, 23, 52, 8, 8, roof);
    const wDoor = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), dark);
    wDoor.position.set(44.93, 2.5, 8);
    wDoor.rotation.y = -Math.PI / 2;
    this.scene.add(wDoor);

    // --- Building C (barracks, west)
    this.addBox(20, 5, 9, -62, 0, 22, concrete);
    this.addBox(21, 0.5, 10, -62, 5, 22, roof);

    // --- Building D (ruin block, south-west)
    this.addBox(12, 4.5, 10, -48, 0, -58, concrete2);
    this.addBox(6, 2.2, 10, -40, 0, -58, concrete); // broken half
    this.addBox(12.6, 0.4, 10.6, -48, 4.5, -58, roof, { collide: false });

    // --- Building E (control building, north-east)
    this.addBox(11, 6, 9, 66, 0, -52, concrete);
    this.addBox(12, 0.5, 10, 66, 6, -52, roof);

    // --- Central plaza: sandbag ring + flags
    for (let a = 0; a < 10; a++) {
      const ang = (a / 10) * Math.PI * 2;
      const sx = Math.cos(ang) * 26;
      const sz = Math.sin(ang) * 26 + 20;
      this.addBox(2.6, 1.05, 0.9, sx, 0, sz, new THREE.MeshStandardMaterial({ color: 0xa08d64, roughness: 1 }), { ry: -ang });
    }

    // --- Containers yard (south-east)
    const contColors = [0xa8503c, 0x4a7a52, 0xb08d3e, 0x50646e];
    const positions: [number, number, number, number][] = [
      [34, 0, 62, 0], [34, 2.65, 62, 0], [40.5, 0, 62, 0],
      [27.5, 0, 62.2, 0.06], [46, 0, 55, Math.PI / 2], [20, 0, 70, 0.12],
    ];
    positions.forEach(([cx, cy, cz, ry], i) => {
      const m = new THREE.MeshStandardMaterial({
        map: makeCanvasTexture(256, paintMetal, 1),
        color: contColors[i % contColors.length],
        roughness: 0.6,
        metalness: 0.4,
      });
      const cont = new THREE.Mesh(new THREE.BoxGeometry(6.1, 2.6, 2.5), m);
      cont.position.set(cx, cy + 1.3, cz);
      cont.rotation.y = ry;
      cont.castShadow = true;
      cont.receiveShadow = true;
      this.scene.add(cont);
      // AABB approx for rotated ones is fine at these small angles
      this.colliders.push({
        minX: cx - 3.1, maxX: cx + 3.1, minY: cy, maxY: cy + 2.6,
        minZ: cz - 1.3, maxZ: cz + 1.3,
      });
    });

    // --- Fuel depot (north-west): tanks
    for (const [tx, tz] of [[-84, -40], [-84, -30], [-76, -35]] as [number, number][]) {
      const tank = new THREE.Mesh(
        new THREE.CylinderGeometry(2.6, 2.6, 6, 20),
        new THREE.MeshStandardMaterial({ map: makeCanvasTexture(256, paintMetal, 2), color: 0x9a9284, roughness: 0.5, metalness: 0.5 })
      );
      tank.position.set(tx, 3, tz);
      tank.castShadow = true;
      tank.receiveShadow = true;
      this.scene.add(tank);
      this.colliders.push({ minX: tx - 2.6, maxX: tx + 2.6, minY: 0, maxY: 6, minZ: tz - 2.6, maxZ: tz + 2.6 });
    }
  }

  // --------------------------------------------------------------- outposts

  private buildOutposts() {
    const sandbag = new THREE.MeshStandardMaterial({ color: 0xa5946c, roughness: 1 });
    const barrier = new THREE.MeshStandardMaterial({ map: makeCanvasTexture(128, paintConcrete), roughness: 0.9 });
    const metal = new THREE.MeshStandardMaterial({ map: makeCanvasTexture(128, paintMetal, 1), roughness: 0.55, metalness: 0.45 });

    const outposts: [number, number, number][] = [
      [-30, 48, 0.5], [58, -20, 2.2], [-70, -14, 1.1], [12, -70, 0.3], [78, 40, 1.8], [-20, -88, 2.6],
    ];
    for (const [x, z, ry] of outposts) {
      // bunker core
      this.addBox(6, 2.4, 4, x, 0, z, barrier, { ry });
      // roof ledge
      this.addBox(6.8, 0.35, 4.8, x, 2.4, z, sandbag, { ry: 0, collide: false });
      // flanking jersey barriers
      this.addBox(2.4, 1.05, 0.55, x + Math.cos(ry) * 5.5, 0, z + Math.sin(ry) * 5.5, barrier, { ry });
      this.addBox(2.4, 1.05, 0.55, x - Math.cos(ry) * 5.5, 0, z - Math.sin(ry) * 5.5, barrier, { ry });
      // ammo crates
      this.addBox(1.1, 0.55, 0.7, x + 2.2, 0, z + 3.2, new THREE.MeshStandardMaterial({ color: 0x4e5b3f, roughness: 0.8 }));
      this.addBox(1.1, 0.55, 0.7, x + 3.0, 0, z + 2.6, new THREE.MeshStandardMaterial({ color: 0x54402f, roughness: 0.8 }));
    }

    // scattered jersey barriers along roads
    const jerries: [number, number, number][] = [
      [-14, 30, 0], [-22, 30, 0], [-14, -6, 0], [-22, -6, 0],
      [8, 20, Math.PI / 2], [8, 8, Math.PI / 2], [30, 14, 0], [-50, -20, Math.PI / 2],
      [40, -40, 0.4], [-34, 66, 0.9], [64, 20, Math.PI / 2], [-8, -44, 0],
    ];
    for (const [x, z, ry] of jerries) {
      this.addBox(2.4, 1.05, 0.55, x, 0, z, barrier, { ry: 0 });
    }

    // barrels clusters
    for (let i = 0; i < 16; i++) {
      const bx = (Math.random() - 0.5) * 190;
      const bz = (Math.random() - 0.5) * 190;
      if (Math.hypot(bx, bz - 96) < 14) continue; // keep player start clear
      const bmat = new THREE.MeshStandardMaterial({ map: makeCanvasTexture(64, paintMetal, 1), color: [0x8a3b2e, 0x51683f, 0x777770][i % 3], roughness: 0.6, metalness: 0.4 });
      const n = 1 + Math.floor(Math.random() * 3);
      for (let j = 0; j < n; j++) {
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.15, 14), bmat);
        barrel.position.set(bx + j * 0.95, 0.575, bz);
        barrel.castShadow = true;
        barrel.receiveShadow = true;
        this.scene.add(barrel);
        this.colliders.push({
          minX: barrel.position.x - 0.42, maxX: barrel.position.x + 0.42,
          minY: 0, maxY: 1.15, minZ: bz - 0.42, maxZ: bz + 0.42,
        });
      }
    }
  }

  // ----------------------------------------------------------- scatter props

  private buildScatterProps() {
    const crate = new THREE.MeshStandardMaterial({ color: 0x6b5a3e, roughness: 0.9 });
    const crate2 = new THREE.MeshStandardMaterial({ color: 0x515c40, roughness: 0.9 });
    for (let i = 0; i < 30; i++) {
      const x = (Math.random() - 0.5) * 200;
      const z = (Math.random() - 0.5) * 200;
      if (Math.hypot(x, z - 96) < 12) continue;
      const s = 0.9 + Math.random() * 0.7;
      const m = this.addBox(s, s, s, x, 0, z, Math.random() > 0.5 ? crate : crate2, { ry: Math.random() * 0.4 });
      if (Math.random() > 0.6) {
        this.addBox(s * 0.8, s * 0.8, s * 0.8, x + 0.1, s, z - 0.05, crate2, { collide: false, ry: Math.random() * 0.5 });
      }
      void m;
    }
    // pallet stacks
    for (let i = 0; i < 8; i++) {
      const x = (Math.random() - 0.5) * 180;
      const z = (Math.random() - 0.5) * 180;
      if (Math.hypot(x, z - 96) < 12) continue;
      this.addBox(1.4, 0.16, 1.4, x, 0, z, crate);
      this.addBox(1.4, 0.16, 1.4, x, 0.16, z, crate, { collide: false });
    }
  }

  // -------------------------------------------------------------- tree line

  private buildTreeLine() {
    const trunk = new THREE.MeshStandardMaterial({ color: 0x6e5638, roughness: 1 });
    const frond = new THREE.MeshStandardMaterial({ color: 0x5d7038, roughness: 1 });
    const dead = new THREE.MeshStandardMaterial({ color: 0x7a6a50, roughness: 1 });

    const palmAt = (x: number, z: number, h: number) => {
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.3, h, 8), trunk);
      t.position.set(x, h / 2, z);
      t.castShadow = true;
      this.scene.add(t);
      for (let f = 0; f < 6; f++) {
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.06, 0.5), frond);
        const a = (f / 6) * Math.PI * 2;
        leaf.position.set(x + Math.cos(a) * 1.1, h + 0.2, z + Math.sin(a) * 1.1);
        leaf.rotation.y = -a;
        leaf.rotation.z = 0.45;
        leaf.castShadow = true;
        this.scene.add(leaf);
      }
      this.colliders.push({ minX: x - 0.3, maxX: x + 0.3, minY: 0, maxY: h, minZ: z - 0.3, maxZ: z + 0.3 });
    };

    // palms along east & south edges
    for (let i = 0; i < 14; i++) {
      palmAt(108 + Math.random() * 8 - 4, -100 + i * 15 + Math.random() * 6, 5 + Math.random() * 3);
    }
    for (let i = 0; i < 8; i++) {
      palmAt(-100 + i * 14, 104 + Math.random() * 8 - 4, 5 + Math.random() * 3);
    }
    // dead trees interior
    for (let i = 0; i < 10; i++) {
      const x = (Math.random() - 0.5) * 190;
      const z = (Math.random() - 0.5) * 190;
      if (Math.hypot(x, z - 96) < 14) continue;
      const h = 3.2 + Math.random() * 2;
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.34, h, 6), dead);
      t.position.set(x, h / 2, z);
      t.castShadow = true;
      this.scene.add(t);
      const br = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.1, 1.6, 5), dead);
      br.position.set(x + 0.4, h * 0.75, z);
      br.rotation.z = -0.8;
      this.scene.add(br);
      this.colliders.push({ minX: x - 0.28, maxX: x + 0.28, minY: 0, maxY: h, minZ: z - 0.28, maxZ: z + 0.28 });
    }
  }

  private buildDistantHills() {
    const hillMat = new THREE.MeshLambertMaterial({ color: 0xbfae8c });
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + Math.random() * 0.2;
      const r = 175 + Math.random() * 40;
      const h = 22 + Math.random() * 34;
      const hill = new THREE.Mesh(new THREE.ConeGeometry(30 + Math.random() * 30, h, 7), hillMat);
      hill.position.set(Math.cos(a) * r, h / 2 - 4, Math.sin(a) * r);
      hill.rotation.y = Math.random() * Math.PI;
      this.scene.add(hill);
    }
  }

  private collectSpawnPoints() {
    const pts: [number, number][] = [
      [-40, -80], [40, -84], [88, -8], [90, 60], [-90, -60], [-88, 44],
      [0, -96], [-58, 78], [62, 84], [-96, 0], [16, 40], [-24, -30],
      [46, 30], [-36, 8], [76, -70], [-70, -84],
    ];
    for (const [x, z] of pts) this.spawnPoints.push(new THREE.Vector3(x, 0, z));
  }

  // -------------------------------------------------------------- simulation

  update(dt: number) {
    for (const c of this.clouds) {
      const parent = c.parent;
      if (!parent) continue;
      parent.position.x += dt * 1.1;
      if (parent.position.x > 150) parent.position.x = -150;
    }
  }

  /** Keep sun shadow frustum centered on the player. */
  trackSun(target: THREE.Vector3) {
    this.sun.position.set(target.x + 60, 95, target.z + 35);
    this.sun.target.position.copy(target);
    this.sun.target.updateMatrixWorld();
  }

  /**
   * Live graphics settings (quality menu).
   *  - shadows: toggle the sun's shadow casting
   *  - shadowSize: shadow map resolution (512..2048)
   *  - fogFar: render distance in meters (also drives the fog curtain)
   */
  applyGraphics(opts: { shadows: boolean; shadowSize: number; fogFar: number }) {
    this.sun.castShadow = opts.shadows;
    const size = Math.max(256, Math.round(opts.shadowSize));
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
    }
    const fog = this.scene.fog;
    if (fog instanceof THREE.Fog) {
      fog.far = Math.max(90, opts.fogFar);
      fog.near = Math.min(70, fog.far * 0.3);
    }
  }

  // --------------------------------------------------------------- collision

  /** Push a circle (XZ) out of any collider it overlaps. Mutates pos.x/z. */
  resolveCircle(pos: THREE.Vector3, radius: number, height = 1.7) {
    const feet = pos.y;
    const headY = pos.y + height;
    for (let iter = 0; iter < 2; iter++) {
      for (const c of this.colliders) {
        if (c.maxY <= feet + 0.25 || c.minY >= headY) continue;
        const cx = Math.max(c.minX, Math.min(pos.x, c.maxX));
        const cz = Math.max(c.minZ, Math.min(pos.z, c.maxZ));
        const dx = pos.x - cx;
        const dz = pos.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 < radius * radius) {
          if (d2 > 1e-8) {
            const d = Math.sqrt(d2);
            pos.x = cx + (dx / d) * radius;
            pos.z = cz + (dz / d) * radius;
          } else {
            // center inside box: push along smallest axis
            const l = Math.abs(pos.x - c.minX);
            const r = Math.abs(c.maxX - pos.x);
            const b = Math.abs(pos.z - c.minZ);
            const t = Math.abs(c.maxZ - pos.z);
            const m = Math.min(l, r, b, t);
            if (m === l) pos.x = c.minX - radius;
            else if (m === r) pos.x = c.maxX + radius;
            else if (m === b) pos.z = c.minZ - radius;
            else pos.z = c.maxZ + radius;
          }
        }
      }
    }
    // world bounds
    pos.x = Math.max(-this.half, Math.min(this.half, pos.x));
    pos.z = Math.max(-this.half, Math.min(this.half, pos.z));
  }

  /** Highest walkable surface under a point (ground 0 or box top). */
  groundHeightAt(x: number, z: number, currentY: number): number {
    let h = 0;
    for (const c of this.colliders) {
      if (x > c.minX - 0.3 && x < c.maxX + 0.3 && z > c.minZ - 0.3 && z < c.maxZ + 0.3) {
        if (c.maxY <= currentY + 0.55 && c.maxY > h) h = c.maxY;
      }
    }
    return h;
  }

  /** Ray vs all AABBs — nearest hit or null. */
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): RayHit | null {
    let best: RayHit | null = null;
    for (const c of this.colliders) {
      const hit = rayBox(origin, dir, c, maxDist);
      if (hit && (!best || hit.dist < best.dist)) best = hit;
    }
    return best;
  }

  /** Line of sight between two points (blocked by any collider). */
  hasLOS(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const dir = new THREE.Vector3().subVectors(to, from);
    const dist = dir.length();
    if (dist < 0.001) return true;
    dir.normalize();
    const hit = this.raycast(from, dir, dist - 0.2);
    return !hit;
  }
}

/** Slab-method ray/AABB test. */
export function rayBox(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  c: BoxCollider,
  maxDist: number
): RayHit | null {
  let tmin = 0;
  let tmax = maxDist;
  let axis = 0;
  let sign = 1;
  const o = [origin.x, origin.y, origin.z];
  const d = [dir.x, dir.y, dir.z];
  const mn = [c.minX, c.minY, c.minZ];
  const mx = [c.maxX, c.maxY, c.maxZ];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < mn[i] || o[i] > mx[i]) return null;
      continue;
    }
    const inv = 1 / d[i];
    let t1 = (mn[i] - o[i]) * inv;
    let t2 = (mx[i] - o[i]) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      axis = i;
      sign = s;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  const point = new THREE.Vector3(
    origin.x + dir.x * tmin,
    origin.y + dir.y * tmin,
    origin.z + dir.z * tmin
  );
  const normal = new THREE.Vector3();
  normal.setComponent(axis, sign);
  return { dist: tmin, point, normal };
}
