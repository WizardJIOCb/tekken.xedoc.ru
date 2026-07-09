import * as THREE from 'three';

const canvas = document.getElementById('c');
const overlay = document.getElementById('overlay');
const titleScreen = document.getElementById('title-screen');
const endScreen = document.getElementById('end-screen');
const endMessage = document.getElementById('end-message');
const startBtn = document.getElementById('start-btn');
const restartBtn = document.getElementById('restart-btn');
const createBattleBtn = document.getElementById('create-battle-btn');
const refreshBattlesBtn = document.getElementById('refresh-battles-btn');
const battleListEl = document.getElementById('battle-list');
const networkStatusEl = document.getElementById('network-status');
const p1HpEl = document.getElementById('p1-hp');
const p2HpEl = document.getElementById('p2-hp');
const p1SpEl = document.getElementById('p1-sp');
const p2SpEl = document.getElementById('p2-sp');
const roundLabel = document.getElementById('round-label');
const comboLabel = document.getElementById('combo-label');
const p2TagEl = document.querySelector('.fighter-hud.right .tag');

const ARENA = { halfW: 14, halfD: 7, groundY: 0 };
const GRAVITY = 28;
const MOVE_SPEED = 7.2;
const JUMP_V = 11.5;
const MAX_HP = 100;
const MAX_SP = 100;
const KO_SLOW_MO_DURATION = 2.8;
const KO_SLOW_MO_SCALE = 0.08;
const NETWORK_INPUT_INTERVAL = 1 / 60;
const NETWORK_SNAPSHOT_INTERVAL = 1 / 45;
const NETWORK_REMOTE_SMOOTHING = 18;
const NETWORK_REMOTE_SNAP_DISTANCE = 4.5;
const NETWORK_LOCAL_CORRECTION_SMOOTHING = 7;
const NETWORK_LOCAL_SNAP_DISTANCE = 5.5;

let scene, camera, renderer, clock;
let keys = {};
let gameState = 'title'; // title | fight | death | end
let round = 1;
let comboTextTimer = 0;
let shake = 0;
let time = 0;
let timeScale = 1;
let deathTimer = 0;
let deathWinner = null;
let bulletTime = 0;

const INPUT_KEYS = ['a', 'd', 'w', 's', 'arrowleft', 'arrowright', 'arrowup', ' ', 'j', 'k', 'l', 'u', 'i'];
const net = {
  socket: null,
  connected: false,
  role: 'local', // local | host | guest
  roomId: null,
  roomName: '',
  remoteKeys: {},
  lastInputJson: '',
  lastInputAt: 0,
  lastSnapshotAt: 0,
  battles: [],
};

const particles = [];
const debris = [];
const breakables = [];
const sparks = [];
const hitSparks = [];

const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();

function isNetworkHost() {
  return net.role === 'host';
}

function isNetworkGuest() {
  return net.role === 'guest';
}

function sendNet(type, payload = {}) {
  if (!net.socket || net.socket.readyState !== WebSocket.OPEN) return;
  net.socket.send(JSON.stringify({ type, ...payload }));
}

function setNetworkStatus(text) {
  if (networkStatusEl) networkStatusEl.textContent = text;
}

function updateNetworkLabels() {
  if (!p2TagEl) return;
  p2TagEl.textContent = net.role === 'local' ? 'AI' : 'P2';
  p2TagEl.classList.toggle('ai', net.role === 'local');
}

function collectInputState(source) {
  const input = {};
  for (const key of INPUT_KEYS) input[key] = !!source[key];
  return input;
}

function resetNetworkTiming() {
  net.lastInputJson = '';
  net.lastInputAt = 0;
  net.lastSnapshotAt = 0;
}

function renderBattleList() {
  if (!battleListEl) return;
  battleListEl.textContent = '';
  const battles = net.battles || [];

  if (!battles.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-battles';
    empty.textContent = 'No battles yet';
    battleListEl.appendChild(empty);
    return;
  }

  for (const battle of battles) {
    const row = document.createElement('div');
    row.className = 'battle-row';

    const name = document.createElement('div');
    name.className = 'battle-name';
    name.textContent = battle.name || battle.id;

    const status = document.createElement('div');
    status.className = 'battle-status';
    status.textContent = battle.status === 'waiting' ? 'WAITING' : 'FIGHTING';

    const join = document.createElement('button');
    join.className = 'small-btn';
    join.type = 'button';
    join.textContent = 'JOIN';
    join.disabled = battle.status !== 'waiting' || battle.id === net.roomId;
    join.onclick = () => joinBattle(battle.id);

    row.append(name, status, join);
    battleListEl.appendChild(row);
  }
}

function connectLobby() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
  net.socket = ws;
  setNetworkStatus('Connecting to lobby...');

  ws.addEventListener('open', () => {
    net.connected = true;
    setNetworkStatus('Lobby connected');
    sendNet('list');
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handleNetworkMessage(msg);
  });

  ws.addEventListener('close', () => {
    net.connected = false;
    net.role = 'local';
    net.roomId = null;
    net.remoteKeys = {};
    resetNetworkTiming();
    updateNetworkLabels();
    setNetworkStatus('Lobby offline. Run npm run dev.');
  });

  ws.addEventListener('error', () => {
    setNetworkStatus('Lobby connection failed');
  });
}

function handleNetworkMessage(msg) {
  if (msg.type === 'hello' || msg.type === 'lobby') {
    net.battles = msg.battles || [];
    renderBattleList();
    return;
  }

  if (msg.type === 'created') {
    net.role = 'host';
    net.roomId = msg.room?.id || null;
    net.roomName = msg.room?.name || '';
    net.remoteKeys = {};
    resetNetworkTiming();
    updateNetworkLabels();
    setNetworkStatus(`${net.roomName} created. Waiting for player...`);
    return;
  }

  if (msg.type === 'joined') {
    net.role = 'guest';
    net.roomId = msg.room?.id || null;
    net.roomName = msg.room?.name || '';
    resetNetworkTiming();
    updateNetworkLabels();
    prepareNetworkFight();
    setNetworkStatus(`Joined ${net.roomName}. You are VEX.`);
    return;
  }

  if (msg.type === 'guestJoined') {
    if (isNetworkHost()) {
      resetNetworkTiming();
      setNetworkStatus('Player joined. Fight!');
      prepareNetworkFight();
    }
    return;
  }

  if (msg.type === 'guestLeft') {
    net.remoteKeys = {};
    setNetworkStatus(`${net.roomName || 'Battle'} is waiting for player...`);
    return;
  }

  if (msg.type === 'remoteInput' && isNetworkHost()) {
    net.remoteKeys = msg.keys || {};
    return;
  }

  if (msg.type === 'snapshot' && isNetworkGuest()) {
    applyNetworkSnapshot(msg.snapshot);
    return;
  }

  if (msg.type === 'rematch') {
    rematch(true);
    return;
  }

  if (msg.type === 'roomClosed') {
    net.role = 'local';
    net.roomId = null;
    net.remoteKeys = {};
    resetNetworkTiming();
    updateNetworkLabels();
    setNetworkStatus(msg.reason || 'Battle closed');
    if (gameState !== 'title') showTitleScreen();
    return;
  }

  if (msg.type === 'errorMessage') {
    setNetworkStatus(msg.message || 'Network error');
  }
}

function createBattle() {
  if (!net.connected) {
    setNetworkStatus('Lobby is not connected');
    return;
  }
  const name = `ARENA-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  sendNet('create', { name });
}

function joinBattle(id) {
  if (!net.connected) {
    setNetworkStatus('Lobby is not connected');
    return;
  }
  sendNet('join', { id });
}

function sendLocalInput(now) {
  if (!isNetworkGuest()) return;
  const input = collectInputState(keys);
  const json = JSON.stringify(input);
  if (json === net.lastInputJson && now - net.lastInputAt < NETWORK_INPUT_INTERVAL) return;
  net.lastInputJson = json;
  net.lastInputAt = now;
  sendNet('input', { keys: input });
}

function snapshotFighter(f) {
  return {
    x: f.x,
    y: f.y,
    z: f.z,
    vx: f.vx,
    vy: f.vy,
    vz: f.vz,
    facing: f.facing,
    hp: f.hp,
    sp: f.sp,
    state: f.state,
    stateT: f.stateT,
    animT: f.animT,
    hitstun: f.hitstun,
    combo: f.combo,
    comboTimer: f.comboTimer,
    onGround: f.onGround,
    dead: f.dead,
    blocked: f.blocked,
    attackHit: f.attackHit,
    smashed: !!f._smashed,
  };
}

function sendNetworkSnapshot(now) {
  if (!isNetworkHost() || !net.roomId || now - net.lastSnapshotAt < NETWORK_SNAPSHOT_INTERVAL) return;
  net.lastSnapshotAt = now;
  sendNet('snapshot', {
    snapshot: {
      gameState,
      round,
      timeScale,
      deathWinner: deathWinner ? deathWinner.side : null,
      winnerName: deathWinner ? deathWinner.name : null,
      comboText: comboLabel.textContent,
      comboTextTimer,
      p1: snapshotFighter(p1),
      p2: snapshotFighter(p2),
    },
  });
}

function applyFighterSnapshot(f, data) {
  if (!data) return;
  const wasDead = f.dead || f.ragdoll;
  const isGuestRemote = isNetworkGuest() && f === p1 && !data.dead;
  const isGuestLocal = isNetworkGuest() && f === p2 && !data.dead;
  const smoothPosition = isGuestRemote || isGuestLocal;

  if (smoothPosition) {
    const dx = data.x - f.x;
    const dy = data.y - f.y;
    const dz = data.z - f.z;
    const dist = Math.hypot(dx, dy, dz);
    f.netTarget = { x: data.x, y: data.y, z: data.z };
    const snapDistance = isGuestLocal ? NETWORK_LOCAL_SNAP_DISTANCE : NETWORK_REMOTE_SNAP_DISTANCE;
    if (dist > snapDistance) {
      f.x = data.x; f.y = data.y; f.z = data.z;
    }
  } else {
    f.netTarget = null;
    f.x = data.x; f.y = data.y; f.z = data.z;
  }
  f.hp = data.hp; f.sp = data.sp;
  f.facing = data.facing;
  const mustApplyState = !isGuestLocal || data.dead || data.hitstun > 0 || ['hit', 'ko', 'win'].includes(data.state);
  if (!isGuestLocal || mustApplyState) {
    f.vx = data.vx; f.vy = data.vy; f.vz = data.vz;
    f.onGround = data.onGround;
  }
  if (mustApplyState) {
    f.state = data.state;
    f.stateT = data.stateT;
    f.animT = data.animT;
    f.hitstun = data.hitstun;
  } else {
    f.hitstun = Math.max(0, f.hitstun);
  }
  f.combo = data.combo;
  f.comboTimer = data.comboTimer;
  f.blocked = data.blocked;
  f.attackHit = data.attackHit;
  f._smashed = data.smashed;

  if (data.dead) {
    f.netTarget = null;
    if (!wasDead) startRagdoll(f, new THREE.Vector3(f.facing, 0.35, 0));
    f.dead = true;
    return;
  }

  if (f.ragdoll) clearRagdoll(f);
  f.dead = false;
  f.root.visible = true;
}

function smoothFighterToNetworkTarget(f, dt, smoothing, snapDistance) {
  if (!f?.netTarget || f.ragdoll || f.dead) return;

  const target = f.netTarget;
  const dx = target.x - f.x;
  const dy = target.y - f.y;
  const dz = target.z - f.z;

  if (Math.hypot(dx, dy, dz) > snapDistance) {
    f.x = target.x;
    f.y = target.y;
    f.z = target.z;
    return;
  }

  const alpha = 1 - Math.exp(-smoothing * dt);
  f.x += dx * alpha;
  f.y += dy * alpha;
  f.z += dz * alpha;
}

function updateNetworkSmoothing(dt) {
  if (!isNetworkGuest()) return;

  smoothFighterToNetworkTarget(p1, dt, NETWORK_REMOTE_SMOOTHING, NETWORK_REMOTE_SNAP_DISTANCE);
  smoothFighterToNetworkTarget(p2, dt, NETWORK_LOCAL_CORRECTION_SMOOTHING, NETWORK_LOCAL_SNAP_DISTANCE);
}

function applyNetworkSnapshot(snapshot) {
  if (!snapshot) return;
  const prevState = gameState;
  round = snapshot.round || round;
  timeScale = snapshot.timeScale || 1;
  deathWinner = snapshot.deathWinner === 'p1' ? p1 : snapshot.deathWinner === 'p2' ? p2 : null;
  comboLabel.textContent = snapshot.comboText || '';
  comboTextTimer = snapshot.comboTextTimer || 0;
  applyFighterSnapshot(p1, snapshot.p1);
  applyFighterSnapshot(p2, snapshot.p2);
  gameState = snapshot.gameState || gameState;

  if (gameState === 'end') {
    endMessage.textContent = `${snapshot.winnerName || 'FIGHTER'} WINS!`;
    endScreen.classList.remove('hidden');
    titleScreen.classList.add('hidden');
    overlay.classList.remove('hidden');
  } else if (prevState !== gameState || !overlay.classList.contains('hidden')) {
    overlay.classList.add('hidden');
    endScreen.classList.add('hidden');
    titleScreen.classList.add('hidden');
  }
}

function showTitleScreen() {
  gameState = 'title';
  overlay.classList.remove('hidden');
  titleScreen.classList.remove('hidden');
  endScreen.classList.add('hidden');
}

function makeWoodTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#6b3f1d';
  g.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 32) {
    const shade = 90 + ((y * 17) % 40);
    g.fillStyle = `rgb(${shade + 40},${shade - 10},${shade - 50})`;
    g.fillRect(0, y, 256, 28);
    g.strokeStyle = `rgba(40,20,8,${0.35 + (y % 3) * 0.1})`;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, y + 30);
    g.lineTo(256, y + 30);
    g.stroke();
  }
  for (let i = 0; i < 40; i++) {
    g.strokeStyle = `rgba(30,15,5,${0.08 + Math.random() * 0.12})`;
    g.beginPath();
    const x = Math.random() * 256;
    g.moveTo(x, 0);
    g.bezierCurveTo(x + 8, 80, x - 10, 160, x + 4, 256);
    g.stroke();
  }
  // metal band / edges
  g.fillStyle = 'rgba(50,30,15,0.45)';
  g.fillRect(0, 0, 256, 10);
  g.fillRect(0, 246, 256, 10);
  g.fillRect(0, 0, 10, 256);
  g.fillRect(246, 0, 10, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const woodMap = makeWoodTexture();

// ─── Materials ───────────────────────────────────────────────
const mat = {
  skin: new THREE.MeshStandardMaterial({ color: 0xffc8a0, roughness: 0.45, metalness: 0.05 }),
  skinDark: new THREE.MeshStandardMaterial({ color: 0xd4a07a, roughness: 0.5, metalness: 0.05 }),
  redArmor: new THREE.MeshStandardMaterial({ color: 0xc41e2a, roughness: 0.35, metalness: 0.55, emissive: 0x3a0508, emissiveIntensity: 0.35 }),
  blueArmor: new THREE.MeshStandardMaterial({ color: 0x1e4ec4, roughness: 0.35, metalness: 0.55, emissive: 0x05103a, emissiveIntensity: 0.35 }),
  black: new THREE.MeshStandardMaterial({ color: 0x1a1a22, roughness: 0.6, metalness: 0.3 }),
  gold: new THREE.MeshStandardMaterial({ color: 0xffc940, roughness: 0.25, metalness: 0.85, emissive: 0x553300, emissiveIntensity: 0.25 }),
  cyan: new THREE.MeshStandardMaterial({ color: 0x44eeff, roughness: 0.2, metalness: 0.7, emissive: 0x114455, emissiveIntensity: 0.4 }),
  hair: new THREE.MeshStandardMaterial({ color: 0x111118, roughness: 0.7, metalness: 0.1 }),
  hairBlue: new THREE.MeshStandardMaterial({ color: 0x1a2a88, roughness: 0.55, metalness: 0.2, emissive: 0x0a1040, emissiveIntensity: 0.2 }),
  floor: new THREE.MeshStandardMaterial({ color: 0x1c2233, roughness: 0.85, metalness: 0.15 }),
  floorAccent: new THREE.MeshStandardMaterial({ color: 0x2a3348, roughness: 0.7, metalness: 0.25 }),
  concrete: new THREE.MeshStandardMaterial({ color: 0x6a6f7a, roughness: 0.9, metalness: 0.05 }),
  brick: new THREE.MeshStandardMaterial({ color: 0x8b3a2f, roughness: 0.85, metalness: 0.05 }),
  metal: new THREE.MeshStandardMaterial({ color: 0x8890a0, roughness: 0.35, metalness: 0.8 }),
  neon: new THREE.MeshStandardMaterial({ color: 0xff3366, emissive: 0xff1144, emissiveIntensity: 1.2, roughness: 0.3, metalness: 0.4 }),
  neonBlue: new THREE.MeshStandardMaterial({ color: 0x33aaff, emissive: 0x1188ff, emissiveIntensity: 1.2, roughness: 0.3, metalness: 0.4 }),
  crate: new THREE.MeshStandardMaterial({
    map: woodMap,
    color: 0xc48a4a,
    roughness: 0.82,
    metalness: 0.08,
  }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0x88ccff, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.1, transmission: 0.4 }),
  pillar: new THREE.MeshStandardMaterial({ color: 0x4a5568, roughness: 0.65, metalness: 0.25 }),
};

function box(w, h, d, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function cyl(rTop, rBot, h, material, x = 0, y = 0, z = 0, segs = 10) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, segs), material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function sphere(r, material, x = 0, y = 0, z = 0, segs = 12) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, segs, segs), material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// ─── Fighter builder ─────────────────────────────────────────
function createFighter(side) {
  const isP1 = side === 'p1';
  const armor = isP1 ? mat.redArmor : mat.blueArmor;
  const accent = isP1 ? mat.gold : mat.cyan;
  const hairMat = isP1 ? mat.hair : mat.hairBlue;
  const name = isP1 ? 'RAZE' : 'VEX';

  const root = new THREE.Group();
  root.name = name;

  // Hip / torso hierarchy for animation
  const hip = new THREE.Group();
  hip.position.y = 1.05;
  root.add(hip);

  const torso = new THREE.Group();
  torso.position.y = 0.15;
  hip.add(torso);

  // Torso body
  const chest = box(0.72, 0.7, 0.42, armor, 0, 0.35, 0);
  torso.add(chest);
  torso.add(box(0.78, 0.18, 0.46, accent, 0, 0.08, 0)); // belt
  torso.add(box(0.5, 0.12, 0.1, accent, 0, 0.55, 0.22)); // chest plate
  torso.add(sphere(0.08, accent, 0, 0.48, 0.24));

  // Abs / lower torso
  torso.add(box(0.55, 0.28, 0.36, armor, 0, -0.05, 0));

  // Head
  const head = new THREE.Group();
  head.position.set(0, 0.85, 0);
  torso.add(head);
  head.add(sphere(0.22, mat.skin, 0, 0.05, 0, 14));
  head.add(box(0.42, 0.16, 0.38, hairMat, 0, 0.2, -0.02));
  if (isP1) {
    // spiky hair
    for (let i = 0; i < 5; i++) {
      const spike = box(0.08, 0.28, 0.08, hairMat, (i - 2) * 0.08, 0.34 + Math.abs(i - 2) * 0.02, -0.04);
      spike.rotation.z = (i - 2) * 0.15;
      spike.rotation.x = -0.25;
      head.add(spike);
    }
  } else {
    // mohawk / side sweep
    head.add(box(0.12, 0.32, 0.3, hairMat, 0, 0.34, -0.02));
    head.add(box(0.36, 0.1, 0.28, hairMat, 0.08, 0.22, 0.02));
  }
  // face
  head.add(sphere(0.035, mat.black, -0.07, 0.08, 0.18));
  head.add(sphere(0.035, mat.black, 0.07, 0.08, 0.18));
  head.add(box(0.1, 0.03, 0.04, mat.skinDark, 0, -0.02, 0.2));
  // shoulders pads
  const lPad = sphere(0.16, armor, -0.48, 0.55, 0);
  const rPad = sphere(0.16, armor, 0.48, 0.55, 0);
  torso.add(lPad, rPad);
  lPad.scale.set(1.1, 0.85, 1);
  rPad.scale.set(1.1, 0.85, 1);

  // Arms
  function makeArm(sign) {
    const arm = new THREE.Group();
    arm.position.set(sign * 0.48, 0.5, 0);
    torso.add(arm);

    const upper = new THREE.Group();
    arm.add(upper);
    upper.add(cyl(0.1, 0.11, 0.42, armor, 0, -0.22, 0));
    upper.add(sphere(0.11, armor, 0, 0, 0));

    const lower = new THREE.Group();
    lower.position.y = -0.44;
    upper.add(lower);
    lower.add(cyl(0.09, 0.1, 0.38, mat.skin, 0, -0.18, 0));
    lower.add(sphere(0.1, mat.skin, 0, 0, 0));
    // fist / glove
    const fist = box(0.16, 0.16, 0.18, accent, 0, -0.4, 0.02);
    lower.add(fist);
    lower.add(box(0.18, 0.08, 0.2, armor, 0, -0.32, 0.02));

    return { arm, upper, lower, fist };
  }

  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);

  // Legs
  function makeLeg(sign) {
    const leg = new THREE.Group();
    leg.position.set(sign * 0.18, 0, 0);
    hip.add(leg);

    const upper = new THREE.Group();
    leg.add(upper);
    upper.add(cyl(0.13, 0.12, 0.5, armor, 0, -0.28, 0));
    upper.add(box(0.28, 0.16, 0.3, armor, 0, -0.05, 0)); // thigh guard

    const lower = new THREE.Group();
    lower.position.y = -0.55;
    upper.add(lower);
    lower.add(cyl(0.1, 0.11, 0.48, mat.black, 0, -0.22, 0));
    lower.add(sphere(0.11, mat.black, 0, 0, 0)); // knee
    // boot
    const boot = box(0.18, 0.14, 0.32, accent, 0, -0.5, 0.05);
    lower.add(boot);
    lower.add(box(0.2, 0.08, 0.18, mat.black, 0, -0.42, -0.02));

    return { leg, upper, lower, boot };
  }

  const leftLeg = makeLeg(-1);
  const rightLeg = makeLeg(1);

  // cape / back detail
  const cape = box(0.55, 0.7, 0.05, isP1 ? mat.neon : mat.neonBlue, 0, 0.2, -0.24);
  cape.material = cape.material.clone();
  cape.material.transparent = true;
  cape.material.opacity = 0.85;
  torso.add(cape);

  scene.add(root);

  return {
    name,
    side,
    root,
    hip,
    torso,
    head,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    cape,
    armor,
    accent,
    // combat state
    x: isP1 ? -5 : 5,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    facing: isP1 ? 1 : -1,
    hp: MAX_HP,
    sp: 0,
    state: 'idle',
    stateT: 0,
    animT: 0,
    hitstun: 0,
    attackHit: false,
    combo: 0,
    comboTimer: 0,
    invuln: 0,
    onGround: true,
    blocked: false,
    ragdoll: null,
    netTarget: null,
    dead: false,
  };
}

// ─── Ragdoll ─────────────────────────────────────────────────
function startRagdoll(f, impactDir) {
  if (f.ragdoll) return;
  f.dead = true;
  f.state = 'ko';
  f.hp = 0;

  // hide animated body
  f.root.visible = false;

  const parts = [];
  const base = new THREE.Vector3(f.x, f.y, f.z);
  const dir = impactDir.clone().normalize();
  const facingYaw = f.facing > 0 ? Math.PI / 2 : -Math.PI / 2;

  const specs = [
    { name: 'torso', w: 0.55, h: 0.55, d: 0.35, ox: 0, oy: 1.25, oz: 0, mat: f.armor, mass: 1.2 },
    { name: 'head', w: 0.28, h: 0.28, d: 0.28, ox: 0, oy: 1.85, oz: 0, mat: mat.skin, mass: 0.5, sphere: true },
    { name: 'lArm', w: 0.16, h: 0.45, d: 0.16, ox: -0.45, oy: 1.35, oz: 0.05, mat: f.armor, mass: 0.35 },
    { name: 'rArm', w: 0.16, h: 0.45, d: 0.16, ox: 0.45, oy: 1.35, oz: 0.05, mat: f.armor, mass: 0.35 },
    { name: 'lLeg', w: 0.18, h: 0.55, d: 0.18, ox: -0.18, oy: 0.55, oz: 0, mat: mat.black, mass: 0.55 },
    { name: 'rLeg', w: 0.18, h: 0.55, d: 0.18, ox: 0.18, oy: 0.55, oz: 0, mat: mat.black, mass: 0.55 },
    { name: 'pelvis', w: 0.42, h: 0.22, d: 0.3, ox: 0, oy: 0.95, oz: 0, mat: f.accent, mass: 0.7 },
  ];

  for (const s of specs) {
    let mesh;
    if (s.sphere) {
      mesh = new THREE.Mesh(new THREE.SphereGeometry(s.w * 0.55, 10, 10), s.mat.clone ? s.mat.clone() : s.mat);
    } else {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(s.w, s.h, s.d), s.mat.clone ? s.mat.clone() : s.mat);
    }
    mesh.castShadow = true;
    // rotate offsets into world facing
    const lx = s.ox;
    const lz = s.oz;
    const wx = Math.cos(facingYaw) * lx - Math.sin(facingYaw) * lz;
    const wz = Math.sin(facingYaw) * lx + Math.cos(facingYaw) * lz;
    mesh.position.set(base.x + wx, base.y + s.oy, base.z + wz);
    mesh.rotation.y = facingYaw;
    mesh.rotation.x = (Math.random() - 0.5) * 0.4;
    mesh.rotation.z = (Math.random() - 0.5) * 0.4;
    scene.add(mesh);

    const kick = 6 + Math.random() * 5;
    const up = 5 + Math.random() * 4;
    parts.push({
      mesh,
      vx: dir.x * kick + (Math.random() - 0.5) * 3 + f.vx * 0.4,
      vy: up + Math.random() * 2 + Math.max(0, f.vy) * 0.3,
      vz: dir.z * kick * 0.5 + (Math.random() - 0.5) * 3 + f.vz * 0.4,
      rx: (Math.random() - 0.5) * 14,
      ry: (Math.random() - 0.5) * 10,
      rz: (Math.random() - 0.5) * 14,
      halfH: s.sphere ? s.w * 0.55 : s.h * 0.5,
      grounded: false,
      bounces: 0,
    });
  }

  f.ragdoll = { parts, age: 0 };
  spawnDust(f.x, 0.4, f.z, 0xffffff, 18);
  spawnHitSpark(f.x, f.y + 1.3, f.z, 0xffee88);
  shake = Math.max(shake, 0.7);
}

function updateRagdoll(f, dt) {
  if (!f.ragdoll) return;
  f.ragdoll.age += dt;

  let cx = 0, cy = 0, cz = 0, n = 0;
  for (const p of f.ragdoll.parts) {
    if (!p.grounded) {
      p.vy -= GRAVITY * 0.85 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += p.rx * dt;
      p.mesh.rotation.y += p.ry * dt;
      p.mesh.rotation.z += p.rz * dt;

      // arena bounds soft
      if (Math.abs(p.mesh.position.x) > ARENA.halfW) {
        p.mesh.position.x = Math.sign(p.mesh.position.x) * ARENA.halfW;
        p.vx *= -0.4;
      }
      if (Math.abs(p.mesh.position.z) > ARENA.halfD) {
        p.mesh.position.z = Math.sign(p.mesh.position.z) * ARENA.halfD;
        p.vz *= -0.4;
      }

      if (p.mesh.position.y < p.halfH) {
        p.mesh.position.y = p.halfH;
        p.vy *= -0.35;
        p.vx *= 0.65;
        p.vz *= 0.65;
        p.rx *= 0.5;
        p.ry *= 0.5;
        p.rz *= 0.5;
        p.bounces++;
        if (p.bounces === 1) spawnDust(p.mesh.position.x, 0.1, p.mesh.position.z, 0xaa9988, 4);
        if (Math.abs(p.vy) < 1.2 || p.bounces > 3) {
          p.grounded = true;
          p.vy = 0;
        }
      }
    } else {
      p.vx *= 0.9;
      p.vz *= 0.9;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.y += p.ry * dt * 0.2;
    }
    cx += p.mesh.position.x;
    cy += p.mesh.position.y;
    cz += p.mesh.position.z;
    n++;
  }

  // track fighter position to ragdoll center for camera
  if (n > 0) {
    f.x = cx / n;
    f.y = Math.max(0, cy / n - 0.8);
    f.z = cz / n;
  }
}

function clearRagdoll(f) {
  if (!f.ragdoll) return;
  for (const p of f.ragdoll.parts) {
    scene.remove(p.mesh);
    if (p.mesh.geometry) p.mesh.geometry.dispose();
  }
  f.ragdoll = null;
  f.root.visible = true;
  f.dead = false;
}

// ─── Animation system ────────────────────────────────────────
function setAnimPose(f, pose, t = 1) {
  const la = f.leftArm;
  const ra = f.rightArm;
  const ll = f.leftLeg;
  const rl = f.rightLeg;

  // reset base
  f.hip.rotation.set(0, 0, 0);
  f.torso.rotation.set(0, 0, 0);
  f.head.rotation.set(0, 0, 0);
  la.arm.rotation.set(0, 0, 0);
  ra.arm.rotation.set(0, 0, 0);
  la.upper.rotation.set(0, 0, 0);
  ra.upper.rotation.set(0, 0, 0);
  la.lower.rotation.set(0, 0, 0);
  ra.lower.rotation.set(0, 0, 0);
  ll.leg.rotation.set(0, 0, 0);
  rl.leg.rotation.set(0, 0, 0);
  ll.upper.rotation.set(0, 0, 0);
  rl.upper.rotation.set(0, 0, 0);
  ll.lower.rotation.set(0, 0, 0);
  rl.lower.rotation.set(0, 0, 0);
  f.hip.position.y = 1.05;
  f.cape.rotation.x = 0.05;

  const s = Math.sin(t);
  const c = Math.cos(t);

  switch (pose) {
    case 'idle': {
      // solid fighting stance — no vertical bob
      f.hip.position.y = 1.0;
      f.hip.rotation.y = 0.12;
      f.torso.rotation.x = 0.12;
      f.torso.rotation.y = -0.18;
      f.head.rotation.y = 0.12;
      f.head.rotation.x = -0.04;

      // lead / rear hands up
      la.upper.rotation.x = -0.95;
      la.upper.rotation.y = 0.55;
      la.upper.rotation.z = 0.35;
      la.lower.rotation.x = -1.35;

      ra.upper.rotation.x = -1.15;
      ra.upper.rotation.y = -0.35;
      ra.upper.rotation.z = -0.45;
      ra.lower.rotation.x = -1.15;

      // staggered feet
      ll.upper.rotation.x = 0.28;
      ll.upper.rotation.y = 0.08;
      ll.lower.rotation.x = 0.18;
      rl.upper.rotation.x = -0.32;
      rl.upper.rotation.y = -0.12;
      rl.lower.rotation.x = 0.42;

      // subtle breath only on arms/cape, no hop
      const breath = Math.sin(t * 2.2) * 0.03;
      la.upper.rotation.x += breath;
      ra.upper.rotation.x += breath * 0.8;
      f.cape.rotation.x = 0.12 + Math.sin(t * 1.6) * 0.02;
      break;
    }
    case 'walk': {
      const swing = Math.sin(t * 9) * 0.55;
      ll.upper.rotation.x = swing;
      rl.upper.rotation.x = -swing;
      ll.lower.rotation.x = Math.max(0, -swing) * 0.6;
      rl.lower.rotation.x = Math.max(0, swing) * 0.6;
      la.upper.rotation.x = -swing * 0.7;
      ra.upper.rotation.x = swing * 0.7;
      la.upper.rotation.z = 0.2;
      ra.upper.rotation.z = -0.2;
      f.hip.position.y = 1.05 + Math.abs(Math.sin(t * 9)) * 0.04;
      f.torso.rotation.y = Math.sin(t * 9) * 0.08;
      f.cape.rotation.x = 0.2 + Math.abs(swing) * 0.15;
      break;
    }
    case 'jump': {
      ll.upper.rotation.x = -0.5;
      rl.upper.rotation.x = -0.35;
      ll.lower.rotation.x = 0.7;
      rl.lower.rotation.x = 0.55;
      la.upper.rotation.x = -0.8;
      ra.upper.rotation.x = -0.9;
      la.upper.rotation.z = 0.4;
      ra.upper.rotation.z = -0.4;
      f.torso.rotation.x = 0.15;
      f.cape.rotation.x = 0.6;
      break;
    }
    case 'punch': {
      // right straight
      const p = Math.min(1, t * 8);
      const ease = p < 0.5 ? p * 2 : 2 - p * 2;
      ra.upper.rotation.x = -1.5 * ease;
      ra.upper.rotation.y = -0.3 * ease;
      ra.lower.rotation.x = -0.2 * ease;
      la.upper.rotation.x = 0.4;
      la.upper.rotation.z = 0.5;
      f.torso.rotation.y = 0.45 * ease;
      f.hip.rotation.y = 0.15 * ease;
      ll.upper.rotation.x = 0.2 * ease;
      rl.upper.rotation.x = -0.15 * ease;
      break;
    }
    case 'kick': {
      const p = Math.min(1, t * 7);
      const ease = p < 0.45 ? p / 0.45 : Math.max(0, 1 - (p - 0.45) / 0.55);
      rl.upper.rotation.x = -1.7 * ease;
      rl.lower.rotation.x = 0.2 * ease;
      ll.upper.rotation.x = 0.25;
      ra.upper.rotation.x = -0.5;
      la.upper.rotation.x = 0.6;
      f.torso.rotation.x = -0.2 * ease;
      f.torso.rotation.y = -0.25 * ease;
      f.hip.position.y = 1.05 + 0.08 * ease;
      break;
    }
    case 'block': {
      la.upper.rotation.x = -1.2;
      ra.upper.rotation.x = -1.15;
      la.upper.rotation.y = 0.5;
      ra.upper.rotation.y = -0.5;
      la.lower.rotation.x = -1.3;
      ra.lower.rotation.x = -1.25;
      la.upper.rotation.z = 0.15;
      ra.upper.rotation.z = -0.15;
      f.torso.rotation.x = 0.15;
      f.hip.position.y = 1.0;
      ll.upper.rotation.x = 0.2;
      rl.upper.rotation.x = 0.15;
      break;
    }
    case 'hit': {
      f.torso.rotation.x = -0.35;
      f.head.rotation.x = -0.25;
      la.upper.rotation.x = -0.8;
      ra.upper.rotation.x = -0.6;
      la.upper.rotation.z = 0.7;
      ra.upper.rotation.z = -0.5;
      ll.upper.rotation.x = 0.3;
      rl.upper.rotation.x = 0.15;
      f.hip.position.y = 1.0;
      break;
    }
    case 'special': {
      // spinning energy punch
      const spin = t * 18;
      ra.upper.rotation.x = -1.4;
      ra.upper.rotation.y = spin;
      ra.lower.rotation.x = -0.4;
      la.upper.rotation.x = 0.5;
      la.upper.rotation.z = 0.6;
      f.torso.rotation.y = Math.sin(spin) * 0.5;
      f.hip.rotation.y = t * 10;
      f.hip.position.y = 1.1 + Math.sin(t * 20) * 0.05;
      f.cape.rotation.x = 0.5;
      break;
    }
    case 'smash': {
      // overhead smash
      const p = Math.min(1, t * 5);
      if (p < 0.4) {
        const u = p / 0.4;
        ra.upper.rotation.x = -2.4 * u;
        la.upper.rotation.x = -2.2 * u;
        f.torso.rotation.x = -0.4 * u;
        f.hip.position.y = 1.05 + 0.15 * u;
      } else {
        const u = (p - 0.4) / 0.6;
        ra.upper.rotation.x = -2.4 + 3.2 * u;
        la.upper.rotation.x = -2.2 + 2.8 * u;
        f.torso.rotation.x = -0.4 + 0.7 * u;
        f.hip.position.y = 1.2 - 0.25 * u;
        ll.upper.rotation.x = 0.3 * u;
        rl.upper.rotation.x = 0.2 * u;
      }
      break;
    }
    case 'win': {
      ra.upper.rotation.x = -2.2;
      ra.upper.rotation.z = -0.2;
      la.upper.rotation.x = 0.3;
      la.upper.rotation.z = 0.4;
      f.torso.rotation.y = 0.2;
      f.hip.position.y = 1.05;
      f.cape.rotation.x = 0.3;
      break;
    }
    case 'ko': {
      f.hip.rotation.x = 1.4;
      f.torso.rotation.x = 0.3;
      la.upper.rotation.x = -0.5;
      ra.upper.rotation.x = -0.3;
      ll.upper.rotation.x = 0.4;
      rl.upper.rotation.x = 0.6;
      f.hip.position.y = 0.35;
      break;
    }
  }
}

function animateFighter(f, dt) {
  if (f.ragdoll) {
    updateRagdoll(f, dt);
    return;
  }

  f.animT += dt;
  f.stateT += dt;
  if (f.hitstun > 0) f.hitstun -= dt;
  if (f.invuln > 0) f.invuln -= dt;
  if (f.comboTimer > 0) {
    f.comboTimer -= dt;
    if (f.comboTimer <= 0) f.combo = 0;
  }

  let pose = f.state;
  if (f.state === 'idle' || f.state === 'walk' || f.state === 'jump') {
    if (!f.onGround) pose = 'jump';
    else if (Math.hypot(f.vx, f.vz) > 0.4) pose = 'walk';
    else pose = 'idle';
  }

  setAnimPose(f, pose, f.animT);

  // Face direction
  f.root.rotation.y = f.facing > 0 ? Math.PI / 2 : -Math.PI / 2;

  // Position
  f.root.position.set(f.x, f.y, f.z);

  // Flash on hit
  const flash = f.hitstun > 0 && Math.sin(time * 50) > 0;
  f.torso.traverse((ch) => {
    if (ch.isMesh && ch.material && ch.material.emissive) {
      if (flash) ch.material.emissiveIntensity = 1.5;
    }
  });
}

// ─── Destructible arena ──────────────────────────────────────
function addBreakable(mesh, opts = {}) {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  const b = {
    mesh,
    hp: opts.hp ?? 30,
    maxHp: opts.hp ?? 30,
    pieces: opts.pieces ?? 8,
    mass: opts.mass ?? 1,
    type: opts.type ?? 'generic',
    broken: false,
    pos: mesh.position.clone(),
    size: opts.size ?? new THREE.Vector3(1, 1, 1),
  };
  breakables.push(b);
  return b;
}

function buildArena() {
  // Floor
  const floor = box(40, 0.4, 24, mat.floor, 0, -0.2, 0);
  floor.receiveShadow = true;
  scene.add(floor);

  // Center ring
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(5.5, 6.2, 48),
    new THREE.MeshStandardMaterial({ color: 0xff4466, emissive: 0xff2244, emissiveIntensity: 0.8, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  scene.add(ring);

  const ring2 = new THREE.Mesh(
    new THREE.RingGeometry(3.2, 3.5, 48),
    new THREE.MeshStandardMaterial({ color: 0x44ccff, emissive: 0x2299ff, emissiveIntensity: 0.7, side: THREE.DoubleSide })
  );
  ring2.rotation.x = -Math.PI / 2;
  ring2.position.y = 0.025;
  scene.add(ring2);

  // Floor tiles pattern
  for (let i = -6; i <= 6; i++) {
    for (let j = -3; j <= 3; j++) {
      if ((i + j) % 2 === 0) continue;
      const tile = box(1.8, 0.05, 1.8, mat.floorAccent, i * 2, 0.01, j * 2);
      tile.receiveShadow = true;
      scene.add(tile);
    }
  }

  // Side platforms / walls
  const wallL = box(0.6, 4, 16, mat.pillar, -16, 2, 0);
  const wallR = box(0.6, 4, 16, mat.pillar, 16, 2, 0);
  scene.add(wallL, wallR);

  // Neon wall strips
  for (const x of [-15.6, 15.6]) {
    const strip = box(0.15, 0.2, 14, x < 0 ? mat.neon : mat.neonBlue, x, 3.5, 0);
    scene.add(strip);
    const strip2 = box(0.15, 0.2, 14, x < 0 ? mat.neon : mat.neonBlue, x, 0.8, 0);
    scene.add(strip2);
  }

  // Back wall with neon grid
  const back = box(34, 8, 0.5, mat.pillar, 0, 4, -10);
  scene.add(back);
  for (let i = -5; i <= 5; i++) {
    const v = box(0.08, 7, 0.08, mat.neon, i * 2.8, 3.5, -9.7);
    scene.add(v);
  }
  for (let i = 0; i < 4; i++) {
    const h = box(30, 0.08, 0.08, mat.neonBlue, 0, 1 + i * 1.8, -9.7);
    scene.add(h);
  }

  // Destructible pillars
  for (const x of [-10, -6, 6, 10]) {
    const pillar = box(1.1, 3.2, 1.1, mat.concrete, x, 1.6, -6.5);
    addBreakable(pillar, { hp: 45, pieces: 12, size: new THREE.Vector3(1.1, 3.2, 1.1), type: 'pillar' });
    // top cap
    const cap = box(1.4, 0.25, 1.4, mat.metal, x, 3.3, -6.5);
    addBreakable(cap, { hp: 20, pieces: 5, size: new THREE.Vector3(1.4, 0.25, 1.4), type: 'cap' });
  }

  // Front pillars (closer to camera sides)
  for (const x of [-11, 11]) {
    const p = box(0.9, 2.6, 0.9, mat.brick, x, 1.3, 4.5);
    addBreakable(p, { hp: 40, pieces: 10, size: new THREE.Vector3(0.9, 2.6, 0.9), type: 'pillar' });
  }

  // Crates
  const crateSpots = [
    [-8, 0.45, 3], [-7.2, 0.45, 3.5], [-7.6, 1.25, 3.2],
    [8, 0.45, 3], [7.2, 0.45, 3.5], [7.5, 1.25, 3.2],
    [-4, 0.45, -4], [4, 0.45, -4],
    [-12, 0.45, 0], [12, 0.45, 0],
    [0, 0.45, -7], [-1, 0.45, -7.5], [1, 1.25, -7.2],
  ];
  for (const [x, y, z] of crateSpots) {
    // unique material instance so hit-flash never bleaches other crates
    const crateMat = mat.crate.clone();
    crateMat.map = woodMap;
    crateMat.color.setHex(0xc48a4a);
    crateMat.emissive.setHex(0x000000);
    crateMat.emissiveIntensity = 0;
    const c = box(0.9, 0.9, 0.9, crateMat, x, y, z);
    c.rotation.y = Math.random() * 0.4;
    addBreakable(c, { hp: 18, pieces: 7, size: new THREE.Vector3(0.9, 0.9, 0.9), type: 'crate' });
  }

  // Barriers / railings
  for (const z of [-8.5, 5.5]) {
    for (let i = -4; i <= 4; i++) {
      if (Math.abs(i) < 2 && z > 0) continue;
      const post = box(0.15, 1.0, 0.15, mat.metal, i * 2.5, 0.5, z);
      addBreakable(post, { hp: 12, pieces: 4, size: new THREE.Vector3(0.15, 1, 0.15), type: 'rail' });
    }
    if (z < 0) {
      const rail = box(22, 0.08, 0.08, mat.metal, 0, 1.0, z);
      addBreakable(rail, { hp: 15, pieces: 8, size: new THREE.Vector3(22, 0.08, 0.08), type: 'rail' });
    }
  }

  // Neon billboards (destructible glass panels)
  for (const x of [-9, 0, 9]) {
    const panel = box(2.4, 1.4, 0.12, mat.glass, x, 5.2, -9.5);
    addBreakable(panel, { hp: 10, pieces: 10, size: new THREE.Vector3(2.4, 1.4, 0.12), type: 'glass' });
    const frame = box(2.6, 1.6, 0.08, mat.metal, x, 5.2, -9.55);
    scene.add(frame);
  }

  // Decorative statues bases
  for (const x of [-13, 13]) {
    const base = box(1.6, 0.5, 1.6, mat.concrete, x, 0.25, -3);
    addBreakable(base, { hp: 35, pieces: 8, size: new THREE.Vector3(1.6, 0.5, 1.6), type: 'base' });
    const statue = box(0.7, 2.2, 0.5, mat.metal, x, 1.6, -3);
    addBreakable(statue, { hp: 50, pieces: 14, size: new THREE.Vector3(0.7, 2.2, 0.5), type: 'statue' });
  }

  // Hanging chains / lamps
  for (const x of [-5, 5]) {
    const chain = cyl(0.04, 0.04, 2.5, mat.metal, x, 6.5, -2, 6);
    scene.add(chain);
    const lamp = sphere(0.35, new THREE.MeshStandardMaterial({
      color: 0xffaa44, emissive: 0xff8822, emissiveIntensity: 1.5, roughness: 0.3, metalness: 0.4
    }), x, 5.1, -2);
    addBreakable(lamp, { hp: 8, pieces: 6, size: new THREE.Vector3(0.5, 0.5, 0.5), type: 'lamp' });
  }
}

function debrisMaterialFor(type) {
  switch (type) {
    case 'crate':
      return new THREE.MeshStandardMaterial({
        map: woodMap,
        color: 0xb8793a,
        roughness: 0.85,
        metalness: 0.05,
        emissive: 0x000000,
        emissiveIntensity: 0,
      });
    case 'glass':
      return new THREE.MeshStandardMaterial({
        color: 0x88ccff,
        transparent: true,
        opacity: 0.55,
        roughness: 0.15,
        metalness: 0.2,
        emissive: 0x112233,
        emissiveIntensity: 0.15,
      });
    case 'pillar':
    case 'base':
      return new THREE.MeshStandardMaterial({ color: 0x6a6f7a, roughness: 0.9, metalness: 0.05, emissive: 0x000000, emissiveIntensity: 0 });
    case 'cap':
    case 'rail':
    case 'statue':
      return new THREE.MeshStandardMaterial({ color: 0x8890a0, roughness: 0.4, metalness: 0.75, emissive: 0x000000, emissiveIntensity: 0 });
    case 'lamp':
      return new THREE.MeshStandardMaterial({ color: 0xffaa44, emissive: 0xff7722, emissiveIntensity: 0.8, roughness: 0.35, metalness: 0.3 });
    default:
      return new THREE.MeshStandardMaterial({ color: 0x8b3a2f, roughness: 0.85, metalness: 0.05, emissive: 0x000000, emissiveIntensity: 0 });
  }
}

function shatter(b, impactDir, force = 8) {
  if (b.broken) return;
  b.broken = true;
  scene.remove(b.mesh);

  const n = b.pieces;
  const size = b.size;
  for (let i = 0; i < n; i++) {
    const sx = size.x * (0.15 + Math.random() * 0.35);
    const sy = size.y * (0.15 + Math.random() * 0.35);
    const sz = size.z * (0.15 + Math.random() * 0.35);
    const material = debrisMaterialFor(b.type);
    // slight color variation so piles don't look flat
    if (material.color && b.type === 'crate') {
      const v = 0.85 + Math.random() * 0.25;
      material.color.multiplyScalar(v);
    }
    const piece = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material);
    piece.castShadow = true;
    piece.receiveShadow = true;
    piece.position.copy(b.mesh.position);
    piece.position.x += (Math.random() - 0.5) * size.x * 0.6;
    piece.position.y += (Math.random() - 0.5) * size.y * 0.6;
    piece.position.z += (Math.random() - 0.5) * size.z * 0.6;
    piece.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    scene.add(piece);

    const dir = impactDir.clone().normalize();
    dir.x += (Math.random() - 0.5) * 1.4;
    dir.y += 0.4 + Math.random() * 1.2;
    dir.z += (Math.random() - 0.5) * 1.4;
    dir.normalize();

    debris.push({
      mesh: piece,
      vx: dir.x * force * (0.6 + Math.random()),
      vy: dir.y * force * (0.7 + Math.random() * 0.8),
      vz: dir.z * force * (0.6 + Math.random()),
      rx: (Math.random() - 0.5) * 12,
      ry: (Math.random() - 0.5) * 12,
      rz: (Math.random() - 0.5) * 12,
      life: 3 + Math.random() * 2,
      grounded: false,
    });
  }

  // dust burst
  spawnDust(b.mesh.position.x, b.mesh.position.y, b.mesh.position.z, b.type === 'glass' ? 0x88ccff : 0x8a5a2a, 16);
  shake = Math.max(shake, 0.25 + force * 0.02);
}

function damageBreakable(b, dmg, fromPos) {
  if (b.broken) return;
  b.hp -= dmg;
  // soft flash without permanently bleaching the shared material
  if (b.mesh.material && b.mesh.material.emissive) {
    const m = b.mesh.material;
    if (!b._baseEmissive) {
      b._baseEmissive = m.emissive.getHex();
      b._baseEmissiveIntensity = m.emissiveIntensity || 0;
    }
    m.emissive.setHex(0x553311);
    m.emissiveIntensity = 0.35;
    setTimeout(() => {
      if (!b.broken && b.mesh.material) {
        b.mesh.material.emissive.setHex(b._baseEmissive ?? 0x000000);
        b.mesh.material.emissiveIntensity = b._baseEmissiveIntensity ?? 0;
      }
    }, 80);
  }
  if (b.hp <= 0) {
    const dir = new THREE.Vector3().subVectors(b.mesh.position, fromPos);
    if (dir.lengthSq() < 0.01) dir.set(Math.random() - 0.5, 1, Math.random() - 0.5);
    shatter(b, dir, 7 + dmg * 0.15);
  }
}

function updateDebris(dt) {
  for (let i = debris.length - 1; i >= 0; i--) {
    const d = debris[i];
    d.life -= dt;
    if (d.life <= 0) {
      scene.remove(d.mesh);
      d.mesh.geometry.dispose();
      debris.splice(i, 1);
      continue;
    }
    if (!d.grounded) {
      d.vy -= GRAVITY * 0.6 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y += d.vy * dt;
      d.mesh.position.z += d.vz * dt;
      d.mesh.rotation.x += d.rx * dt;
      d.mesh.rotation.y += d.ry * dt;
      d.mesh.rotation.z += d.rz * dt;
      if (d.mesh.position.y < 0.08) {
        d.mesh.position.y = 0.08;
        d.vy *= -0.25;
        d.vx *= 0.6;
        d.vz *= 0.6;
        if (Math.abs(d.vy) < 0.8) {
          d.grounded = true;
          d.vx *= 0.3;
          d.vz *= 0.3;
        }
      }
    } else {
      d.vx *= 0.9;
      d.vz *= 0.9;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.z += d.vz * dt;
      if (d.life < 1 && d.mesh.material) {
        d.mesh.material.transparent = true;
        d.mesh.material.opacity = d.life;
      }
    }
  }
}

// ─── Particles ───────────────────────────────────────────────
function spawnDust(x, y, z, color, count = 10) {
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.05 + Math.random() * 0.08, 6, 6),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 })
    );
    m.position.set(x, y, z);
    scene.add(m);
    particles.push({
      mesh: m,
      vx: (Math.random() - 0.5) * 4,
      vy: 1 + Math.random() * 3,
      vz: (Math.random() - 0.5) * 4,
      life: 0.4 + Math.random() * 0.5,
      maxLife: 0.7,
      type: 'dust',
    });
  }
}

function spawnHitSpark(x, y, z, color = 0xffee55) {
  for (let i = 0; i < 14; i++) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.08, 0.25),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 })
    );
    m.position.set(x, y, z);
    scene.add(m);
    const a = Math.random() * Math.PI * 2;
    const elev = Math.random() * Math.PI;
    const sp = 4 + Math.random() * 8;
    particles.push({
      mesh: m,
      vx: Math.cos(a) * Math.sin(elev) * sp,
      vy: Math.cos(elev) * sp,
      vz: Math.sin(a) * Math.sin(elev) * sp,
      life: 0.25 + Math.random() * 0.25,
      maxLife: 0.4,
      type: 'spark',
    });
  }
  // flash sphere
  const flash = new THREE.Mesh(
    new THREE.SphereGeometry(0.35, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 })
  );
  flash.position.set(x, y, z);
  scene.add(flash);
  particles.push({ mesh: flash, vx: 0, vy: 0, vz: 0, life: 0.12, maxLife: 0.12, type: 'flash' });
}

function spawnEnergyRing(x, y, z, color) {
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.3, 0.06, 8, 24),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 })
  );
  ring.position.set(x, y, z);
  ring.rotation.x = Math.PI / 2;
  scene.add(ring);
  particles.push({ mesh: ring, vx: 0, vy: 0.5, vz: 0, life: 0.4, maxLife: 0.4, type: 'ring', scale: 1 });
}

function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      scene.remove(p.mesh);
      if (p.mesh.geometry) p.mesh.geometry.dispose();
      particles.splice(i, 1);
      continue;
    }
    p.mesh.position.x += p.vx * dt;
    p.mesh.position.y += p.vy * dt;
    p.mesh.position.z += p.vz * dt;
    if (p.type === 'dust') {
      p.vy -= 4 * dt;
      p.mesh.scale.multiplyScalar(1 + dt * 2);
    }
    if (p.type === 'spark') {
      p.vy -= 12 * dt;
      p.mesh.lookAt(p.mesh.position.x + p.vx, p.mesh.position.y + p.vy, p.mesh.position.z + p.vz);
    }
    if (p.type === 'flash') {
      p.mesh.scale.setScalar(1 + (1 - p.life / p.maxLife) * 2);
    }
    if (p.type === 'ring') {
      p.scale += dt * 6;
      p.mesh.scale.setScalar(p.scale);
    }
    if (p.mesh.material) {
      p.mesh.material.opacity = Math.max(0, p.life / p.maxLife);
    }
  }
}

// ─── Combat ──────────────────────────────────────────────────
const ATTACKS = {
  punch: { dmg: 8, range: 1.9, height: 1.5, duration: 0.38, hitAt: 0.12, knock: 3.5, sp: 8, breakDmg: 12 },
  kick: { dmg: 14, range: 2.3, height: 1.2, duration: 0.48, hitAt: 0.18, knock: 5.5, sp: 12, breakDmg: 18 },
  special: { dmg: 22, range: 2.8, height: 1.5, duration: 0.7, hitAt: 0.25, knock: 9, sp: -40, breakDmg: 35 },
  smash: { dmg: 28, range: 2.6, height: 0.8, duration: 0.85, hitAt: 0.45, knock: 12, sp: -55, breakDmg: 55 },
};

function canAct(f) {
  return f.hitstun <= 0 && !['punch', 'kick', 'special', 'smash', 'block', 'ko', 'win'].includes(f.state);
}

function startAttack(f, type) {
  if (!canAct(f) && type !== 'block') return false;
  if (type === 'block') {
    if (f.state === 'jump' || !f.onGround) return false;
    f.state = 'block';
    f.stateT = 0;
    f.blocked = true;
    return true;
  }
  const atk = ATTACKS[type];
  if (!atk) return false;
  if ((type === 'special' || type === 'smash') && f.sp < Math.abs(atk.sp)) return false;
  if (type === 'special' || type === 'smash') f.sp = Math.max(0, f.sp + atk.sp);

  f.state = type;
  f.stateT = 0;
  f.attackHit = false;
  f.animT = 0;
  return true;
}

function getHitPoint(f) {
  return new THREE.Vector3(f.x + f.facing * 1.2, f.y + 1.4, f.z);
}

function tryHit(attacker, defender, atk) {
  if (attacker.attackHit) return;
  if (attacker.stateT < atk.hitAt || attacker.stateT > atk.hitAt + 0.12) return;

  const dx = defender.x - attacker.x;
  const dz = defender.z - attacker.z;
  const dist = Math.hypot(dx, dz);
  const inFront = dx * attacker.facing > -0.3;

  if (dist < atk.range && inFront && Math.abs(dz) < 1.6 && !defender.dead && defender.state !== 'ko') {
    attacker.attackHit = true;

    // break nearby props on hit
    breakNear(attacker.x + attacker.facing * 1.5, attacker.y + 1.2, attacker.z, atk.breakDmg, 2.2);

    if (defender.state === 'block' && defender.onGround) {
      defender.vx = attacker.facing * atk.knock * 0.35;
      defender.sp = Math.min(MAX_SP, defender.sp + 5);
      spawnHitSpark(defender.x - defender.facing * 0.4, defender.y + 1.4, defender.z, 0x88aaff);
      shake = Math.max(shake, 0.12);
      return;
    }

    if (defender.invuln > 0) return;

    const dmg = atk.dmg * (1 + attacker.combo * 0.05);
    defender.hp = Math.max(0, defender.hp - dmg);
    defender.hitstun = 0.28 + atk.dmg * 0.008;
    defender.state = 'hit';
    defender.stateT = 0;
    defender.vx = attacker.facing * atk.knock;
    defender.vy = atk.knock > 8 ? 4 : 2.2;
    defender.onGround = false;
    defender.combo = 0;

    attacker.combo++;
    attacker.comboTimer = 1.6;
    attacker.sp = Math.min(MAX_SP, attacker.sp + (atk.sp > 0 ? atk.sp : 15));

    const hp = getHitPoint(defender);
    spawnHitSpark(hp.x, hp.y, hp.z, attacker.side === 'p1' ? 0xffaa33 : 0x66ccff);
    if (atk.dmg >= 20) spawnEnergyRing(hp.x, hp.y, hp.z, attacker.side === 'p1' ? 0xff4466 : 0x44aaff);
    shake = Math.max(shake, 0.15 + atk.dmg * 0.012);

    comboLabel.textContent = attacker.combo > 1 ? `${attacker.combo} HIT COMBO!` : '';
    comboTextTimer = 1.2;

    if (defender.hp <= 0) {
      triggerDeath(defender, attacker, new THREE.Vector3(attacker.facing, 0.35, (Math.random() - 0.5) * 0.4));
    }
  }
}

function triggerDeath(loser, winner, impactDir) {
  if (gameState !== 'fight' || loser.dead) return;
  startRagdoll(loser, impactDir);
  winner.state = 'win';
  winner.stateT = 0;
  winner.vx = 0;
  winner.vz = 0;
  deathWinner = winner;
  deathTimer = 5.0;
  bulletTime = KO_SLOW_MO_DURATION;
  timeScale = KO_SLOW_MO_SCALE;
  gameState = 'death';
  comboLabel.textContent = 'K.O.!';
  comboTextTimer = 5;
  breakNear(loser.x, 0.5, loser.z, 30, 3.2);
}

function breakNear(x, y, z, dmg, radius) {
  const from = new THREE.Vector3(x, y, z);
  for (const b of breakables) {
    if (b.broken) continue;
    const d = b.mesh.position.distanceTo(from);
    if (d < radius + Math.max(b.size.x, b.size.y) * 0.5) {
      damageBreakable(b, dmg * (1 - d / (radius + 2)), from);
    }
  }
}

function smashGround(f) {
  // ground pound AOE break
  breakNear(f.x, 0.5, f.z, 40, 3.5);
  spawnDust(f.x, 0.2, f.z, 0xddbb88, 24);
  spawnEnergyRing(f.x, 0.3, f.z, f.side === 'p1' ? 0xff3355 : 0x33aaff);
  shake = Math.max(shake, 0.45);
}

// ─── Physics ─────────────────────────────────────────────────
function updateFighterPhysics(f, dt, resolveCombat = true) {
  if (f.ragdoll || f.dead) return;

  f.vy -= GRAVITY * dt;
  f.x += f.vx * dt;
  f.y += f.vy * dt;
  f.z += f.vz * dt;

  // friction
  if (f.onGround) {
    f.vx *= Math.pow(0.01, dt);
    f.vz *= Math.pow(0.01, dt);
  } else {
    f.vx *= Math.pow(0.2, dt);
    f.vz *= Math.pow(0.2, dt);
  }

  // ground
  if (f.y <= 0) {
    if (!f.onGround && f.vy < -2) {
      spawnDust(f.x, 0.1, f.z, 0x8899aa, 6);
    }
    f.y = 0;
    f.vy = 0;
    f.onGround = true;
  } else {
    f.onGround = false;
  }

  // bounds
  f.x = THREE.MathUtils.clamp(f.x, -ARENA.halfW, ARENA.halfW);
  f.z = THREE.MathUtils.clamp(f.z, -ARENA.halfD, ARENA.halfD);

  // attack resolution
  if (['punch', 'kick', 'special', 'smash'].includes(f.state)) {
    const atk = ATTACKS[f.state];
    const opp = f === p1 ? p2 : p1;
    if (resolveCombat && gameState === 'fight') tryHit(f, opp, atk);

    // smash hits ground
    if (resolveCombat && f.state === 'smash' && f.stateT >= atk.hitAt && f.stateT < atk.hitAt + 0.05 && !f._smashed) {
      f._smashed = true;
      smashGround(f);
    }

    if (f.stateT >= atk.duration) {
      f.state = f === deathWinner ? 'win' : 'idle';
      f.stateT = 0;
      f._smashed = false;
    }
  } else if (f.state === 'block') {
    if (isHumanControlled(f) && !isBlockHeld(f)) {
      f.state = 'idle';
      f.blocked = false;
    } else if (!isHumanControlled(f) && f === p2 && f.stateT > 0.5) {
      f.state = 'idle';
      f.blocked = false;
    }
  } else if (f.state === 'hit') {
    if (f.hitstun <= 0) {
      f.state = f.onGround ? 'idle' : 'jump';
      f.stateT = 0;
    }
  }
}

// ─── AI ──────────────────────────────────────────────────────
function updateAI(dt) {
  if (gameState !== 'fight' || p2.dead || p1.dead) return;

  const distX = p1.x - p2.x;
  const distZ = p1.z - p2.z;
  const absDist = Math.hypot(distX, distZ);
  faceEachOther();

  if (p2.hitstun > 0 || ['punch', 'kick', 'special', 'smash', 'hit', 'win'].includes(p2.state)) return;

  // block if player attacking close
  if (['punch', 'kick', 'special', 'smash'].includes(p1.state) && absDist < 2.8 && Math.random() < 0.55) {
    startAttack(p2, 'block');
    return;
  }

  if (absDist > 3.2) {
    p2.vx = Math.sign(distX) * MOVE_SPEED * 0.85;
    p2.vz = Math.sign(distZ) * MOVE_SPEED * 0.55;
    if (p2.state !== 'block') p2.state = Math.hypot(p2.vx, p2.vz) > 0.5 ? 'walk' : 'idle';
  } else if (absDist < 1.3) {
    p2.vx = -Math.sign(distX) * MOVE_SPEED * 0.45;
    p2.vz = -Math.sign(distZ || 1) * MOVE_SPEED * 0.25;
  } else {
    p2.vx *= 0.8;
    // slight depth match
    if (Math.abs(distZ) > 0.6) p2.vz = Math.sign(distZ) * MOVE_SPEED * 0.4;
    else p2.vz *= 0.75;
  }

  // occasional jump
  if (p2.onGround && Math.random() < 0.004) {
    p2.vy = JUMP_V;
    p2.onGround = false;
    p2.state = 'jump';
  }

  // attacks
  if (absDist < 2.5 && Math.abs(distZ) < 1.4 && Math.random() < 0.035) {
    startAttack(p2, Math.random() > 0.4 ? 'punch' : 'kick');
  } else if (absDist < 3 && p2.sp >= 40 && Math.random() < 0.012) {
    startAttack(p2, Math.random() > 0.5 ? 'special' : 'smash');
  }
}

// ─── Input ───────────────────────────────────────────────────
function isHumanControlled(f) {
  if (isNetworkGuest()) return f === p2;
  return f === p1 || (isNetworkHost() && f === p2);
}

function isBlockHeld(f) {
  if (f === p2 && isNetworkHost()) return !!net.remoteKeys['l'];
  if ((f === p1 && !isNetworkGuest()) || (f === p2 && isNetworkGuest())) return !!keys['l'];
  return false;
}

function applyInputToFighter(f, input) {
  if (gameState !== 'fight' || f.dead) return;

  if (f.hitstun > 0 || ['punch', 'kick', 'special', 'smash', 'hit'].includes(f.state)) {
    // still allow facing
  } else {
    let mx = 0;
    let mz = 0;
    if (input['a'] || input['arrowleft']) mx -= 1;
    if (input['d'] || input['arrowright']) mx += 1;
    // W/S = depth (forward/back on arena), Space = jump
    if (input['w']) mz -= 1;
    if (input['s']) mz += 1;

    if (mx !== 0 || mz !== 0) {
      const len = Math.hypot(mx, mz) || 1;
      f.vx = (mx / len) * MOVE_SPEED;
      f.vz = (mz / len) * MOVE_SPEED;
      if (f.onGround && f.state !== 'block') f.state = 'walk';
    } else {
      if (f.state === 'walk') f.state = 'idle';
    }

    if ((input[' '] || input['arrowup']) && f.onGround) {
      f.vy = JUMP_V;
      f.onGround = false;
      f.state = 'jump';
    }

    if (input['l']) startAttack(f, 'block');
    if (input['j']) startAttack(f, 'punch');
    if (input['k']) startAttack(f, 'kick');
    if (input['u']) startAttack(f, 'special');
    if (input['i']) startAttack(f, 'smash');
  }
}

function handlePlayerInput() {
  if (gameState !== 'fight') return;

  applyInputToFighter(p1, keys);
  if (isNetworkHost()) applyInputToFighter(p2, net.remoteKeys);

  // always face each other while alive
  faceEachOther();
}

function faceEachOther() {
  if (!p1.dead && p1.state !== 'ko') {
    p1.facing = p2.x >= p1.x ? 1 : -1;
  }
  if (!p2.dead && p2.state !== 'ko') {
    p2.facing = p1.x >= p2.x ? 1 : -1;
  }
}

// ─── Camera ──────────────────────────────────────────────────
const camTarget = new THREE.Vector3();
const camPos = new THREE.Vector3(0, 5, 12);

function updateCamera(dt) {
  let midX = (p1.x + p2.x) / 2;
  let midY = 1.4;
  let midZ = (p1.z + p2.z) / 2;
  let dist = Math.hypot(p1.x - p2.x, p1.z - p2.z);

  // during death, focus on ragdoll body
  if (gameState === 'death') {
    const corpse = p1.dead ? p1 : p2;
    midX = THREE.MathUtils.lerp(midX, corpse.x, 0.65);
    midY = THREE.MathUtils.lerp(1.4, corpse.y + 0.9, 0.7);
    midZ = THREE.MathUtils.lerp(midZ, corpse.z, 0.65);
    dist = 4;
  }

  const zoom = THREE.MathUtils.clamp(10 + dist * 0.55, gameState === 'death' ? 8 : 10, 18);

  camTarget.lerp(tmpV.set(midX, midY, midZ), 1 - Math.pow(0.001, dt));
  const desired = tmpV2.set(midX, 4.2 + dist * 0.08, midZ + zoom);
  if (gameState === 'death') {
    desired.y = 3.2 + midY * 0.3;
    desired.z = midZ + 7.5;
  }
  camPos.lerp(desired, 1 - Math.pow(0.0008, dt));

  // shake
  let sx = 0, sy = 0;
  if (shake > 0) {
    sx = (Math.random() - 0.5) * shake;
    sy = (Math.random() - 0.5) * shake;
    shake = Math.max(0, shake - dt * 2.5);
  }

  camera.position.set(camPos.x + sx, camPos.y + sy, camPos.z);
  camera.lookAt(camTarget.x, camTarget.y, camTarget.z);
}

// ─── UI / Game flow ──────────────────────────────────────────
function updateUI() {
  p1HpEl.style.width = `${Math.max(0, p1.hp)}%`;
  p2HpEl.style.width = `${Math.max(0, p2.hp)}%`;
  p1SpEl.style.width = `${Math.max(0, p1.sp)}%`;
  p2SpEl.style.width = `${Math.max(0, p2.sp)}%`;
  roundLabel.textContent = `ROUND ${round}`;
  if (comboTextTimer > 0) {
    comboTextTimer -= 1 / 60;
    if (comboTextTimer <= 0) comboLabel.textContent = '';
  }
}

function showWinnerScreen() {
  gameState = 'end';
  timeScale = 1;
  bulletTime = 0;
  const winner = deathWinner || (p1.hp <= 0 ? p2 : p1);
  if (winner && !winner.dead) {
    winner.state = 'win';
    winner.stateT = 0;
  }
  endMessage.textContent = `${winner.name} WINS!`;
  endScreen.classList.remove('hidden');
  titleScreen.classList.add('hidden');
  overlay.classList.remove('hidden');
}

function updateDeathSequence(rawDt) {
  if (gameState !== 'death') return;

  // real-time countdown (not affected by bullet time)
  deathTimer -= rawDt;

  if (bulletTime > 0) {
    bulletTime -= rawDt;
    // ease from slow-mo back toward normal
    const t = 1 - Math.max(0, bulletTime) / KO_SLOW_MO_DURATION;
    const eased = Math.min(1, t) * Math.min(1, t);
    timeScale = THREE.MathUtils.lerp(KO_SLOW_MO_SCALE, 1, eased);
    if (bulletTime <= 0) timeScale = 1;
  }

  if (deathTimer <= 0) {
    showWinnerScreen();
  }
}

function resetFighters() {
  clearRagdoll(p1);
  clearRagdoll(p2);
  p1.x = -5; p1.y = 0; p1.z = 0; p1.vx = 0; p1.vy = 0; p1.vz = 0;
  p2.x = 5; p2.y = 0; p2.z = 0; p2.vx = 0; p2.vy = 0; p2.vz = 0;
  p1.hp = MAX_HP; p2.hp = MAX_HP;
  p1.sp = 0; p2.sp = 0;
  p1.state = 'idle'; p2.state = 'idle';
  p1.stateT = 0; p2.stateT = 0;
  p1.hitstun = 0; p2.hitstun = 0;
  p1.combo = 0; p2.combo = 0;
  p1.facing = 1; p2.facing = -1;
  p1.onGround = true; p2.onGround = true;
  p1._smashed = false; p2._smashed = false;
  p1.dead = false; p2.dead = false;
  p1.netTarget = null; p2.netTarget = null;
  p1.root.visible = true; p2.root.visible = true;
  deathWinner = null;
  deathTimer = 0;
  bulletTime = 0;
  timeScale = 1;
}

function prepareNetworkFight() {
  resetNetworkTiming();
  resetFighters();
  gameState = 'fight';
  overlay.classList.add('hidden');
  endScreen.classList.add('hidden');
  titleScreen.classList.add('hidden');
  comboLabel.textContent = '';
}

function startFight() {
  if (net.role !== 'local' && net.roomId) sendNet('leave');
  net.role = 'local';
  net.roomId = null;
  net.remoteKeys = {};
  resetNetworkTiming();
  updateNetworkLabels();
  resetFighters();
  gameState = 'fight';
  overlay.classList.add('hidden');
  endScreen.classList.add('hidden');
  titleScreen.classList.add('hidden');
  comboLabel.textContent = '';
}

function rematch(fromNetwork = false) {
  if (!fromNetwork && net.role !== 'local') {
    sendNet('rematch');
    return;
  }
  round = round >= 3 ? 1 : round + 1;
  // rebuild some breakables if too many broken — optional light restore
  if (net.role === 'local') startFight();
  else prepareNetworkFight();
}

// ─── Init ────────────────────────────────────────────────────
let p1, p2;

function init() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0c18);
  scene.fog = new THREE.Fog(0x0a0c18, 22, 55);

  camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 5, 14);

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  // Lights
  const amb = new THREE.AmbientLight(0x4466aa, 0.45);
  scene.add(amb);

  const hemi = new THREE.HemisphereLight(0x8899ff, 0x221811, 0.55);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffe0cc, 1.35);
  key.position.set(6, 14, 8);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 40;
  key.shadow.camera.left = -18;
  key.shadow.camera.right = 18;
  key.shadow.camera.top = 12;
  key.shadow.camera.bottom = -12;
  scene.add(key);

  const fill = new THREE.DirectionalLight(0x4488ff, 0.45);
  fill.position.set(-8, 6, -4);
  scene.add(fill);

  const rim = new THREE.PointLight(0xff2266, 40, 30);
  rim.position.set(0, 4, -8);
  scene.add(rim);

  const rim2 = new THREE.PointLight(0x22aaff, 35, 28);
  rim2.position.set(0, 3, 6);
  scene.add(rim2);

  // Spotlights on fighters area
  const spot1 = new THREE.SpotLight(0xff8866, 60, 40, 0.5, 0.4);
  spot1.position.set(-6, 12, 4);
  spot1.target.position.set(-4, 0, 0);
  scene.add(spot1, spot1.target);

  const spot2 = new THREE.SpotLight(0x6688ff, 60, 40, 0.5, 0.4);
  spot2.position.set(6, 12, 4);
  spot2.target.position.set(4, 0, 0);
  scene.add(spot2, spot2.target);

  buildArena();
  p1 = createFighter('p1');
  p2 = createFighter('p2');
  resetFighters();

  clock = new THREE.Clock();

  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', (e) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
    keys[k] = true;
    if (e.code === 'Space') keys[' '] = true;
    if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k) || e.code === 'Space') e.preventDefault();
    if (e.key === 'Enter' && gameState === 'title' && net.role === 'local') startFight();
    if (e.key === 'Enter' && gameState === 'end') rematch();
  });
  window.addEventListener('keyup', (e) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
    keys[k] = false;
    if (e.code === 'Space') keys[' '] = false;
  });

  startBtn.onclick = startFight;
  restartBtn.onclick = rematch;
  createBattleBtn.onclick = createBattle;
  refreshBattlesBtn.onclick = () => sendNet('list');
  updateNetworkLabels();
  renderBattleList();
  connectLobby();

  // title idle anim
  gameState = 'title';
  overlay.classList.remove('hidden');
  titleScreen.classList.remove('hidden');
  endScreen.classList.add('hidden');

  loop();
}

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function loop() {
  requestAnimationFrame(loop);
  const rawDt = Math.min(clock.getDelta(), 0.05);
  const dt = rawDt * timeScale;
  const netNow = performance.now() / 1000;
  time += dt;

  sendLocalInput(netNow);

  if (gameState === 'death' && !isNetworkGuest()) {
    updateDeathSequence(rawDt);
  }

  if (gameState === 'fight' || gameState === 'death' || gameState === 'end' || gameState === 'title') {
    if (gameState === 'fight') {
      if (!isNetworkGuest()) {
        handlePlayerInput();
        if (!isNetworkHost()) updateAI(dt);
        updateFighterPhysics(p1, dt);
        updateFighterPhysics(p2, dt);
      } else {
        applyInputToFighter(p2, keys);
        faceEachOther();
        updateFighterPhysics(p2, dt, false);
      }
    } else if (gameState === 'death') {
      // winner freezes in win pose; loser ragdolls in slow-mo
      if (deathWinner && deathWinner.state !== 'win' && !['punch', 'kick', 'special', 'smash'].includes(deathWinner.state)) {
        deathWinner.state = 'win';
      }
      if (!isNetworkGuest()) {
        updateFighterPhysics(p1, dt);
        updateFighterPhysics(p2, dt);
      }
    } else if (gameState === 'title') {
      p1.facing = 1;
      p2.facing = -1;
    }

    updateNetworkSmoothing(dt);
    animateFighter(p1, dt);
    animateFighter(p2, dt);
    updateDebris(dt);
    updateParticles(dt);
    updateCamera(dt);
    updateUI();

    mat.neon.emissiveIntensity = 1.0 + Math.sin(time * 3) * 0.3;
    mat.neonBlue.emissiveIntensity = 1.0 + Math.cos(time * 2.5) * 0.3;
  }

  sendNetworkSnapshot(netNow);
  renderer.render(scene, camera);
}

init();
