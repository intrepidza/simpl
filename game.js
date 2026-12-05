const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const TILE = 40;
const touchUI = window.matchMedia('(pointer: coarse)').matches; // phones/tablets get on-screen buttons
const analog = { x: 0, y: 0 }; // on-screen movement stick, each axis -1..1 (length 0..1 scales speed)
const mouseAim = { down: false, x: 0, y: 0 }; // left button held, and cursor position in game coordinates
// --- Walls: temporary lines that block movement and shots ---
const WALL_SPAWN_INTERVAL = 6;  // seconds between new walls
const WALL_LIFETIME = 5;        // seconds each wall lasts
const WALL_THICKNESS = 8;
const walls = [];               // {x, y (centre), w, h, age}
let wallTimer = WALL_SPAWN_INTERVAL;

// Would a square of side `size` centred at (x, y) overlap a wall?
function hitsWall(x, y, size) {
  return walls.some(w => Math.abs(x - w.x) < (size + w.w) / 2 && Math.abs(y - w.y) < (size + w.h) / 2);
}

function spawnWall() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const horizontal = Math.random() < 0.5;
    // walls span the whole play area: full width if horizontal, full height if vertical
    const w = horizontal ? canvas.width : WALL_THICKNESS;
    const h = horizontal ? WALL_THICKNESS : canvas.height;
    const wall = { x: w / 2 + Math.random() * (canvas.width - w), y: h / 2 + Math.random() * (canvas.height - h), w, h, age: 0 };
    // never drop a wall on (or right next to) the player, so they can't get stuck inside one
    // (a full-length wall can't always avoid every enemy; enemies caught in one just walk out)
    const clear = Math.abs(player.x - wall.x) > w / 2 + 30 || Math.abs(player.y - wall.y) > h / 2 + 30;
    if (clear) { walls.push(wall); return; }
  }
}

function updateWalls(dt) {
  for (let i = walls.length - 1; i >= 0; i--) {
    walls[i].age += dt;
    if (walls[i].age >= WALL_LIFETIME) walls.splice(i, 1);
  }
  wallTimer -= dt;
  if (wallTimer <= 0) {
    wallTimer = WALL_SPAWN_INTERVAL;
    spawnWall();
  }
}

// Move the player in small steps so even a jump can't skip through a wall; slides along walls
function movePlayer(mx, my) {
  const half = player.size / 2;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(mx), Math.abs(my)) / 4));
  for (let i = 0; i < steps; i++) {
    const nx = Math.min(canvas.width - half, Math.max(half, player.x + mx / steps));
    if (!hitsWall(nx, player.y, player.size)) player.x = nx;
    const ny = Math.min(canvas.height - half, Math.max(half, player.y + my / steps));
    if (!hitsWall(player.x, ny, player.size)) player.y = ny;
  }
}

const aim = { x: 0, y: 0 };    // on-screen aim stick: while pushed past its deadzone, fire in that direction

// --- Sound (synthesized with the Web Audio API, no audio files needed) ---
let audioCtx = null;
let muted = false;
let lastEnemyShotSound = 0;

function getAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (err) { return null; }
  }
  // Browsers only allow audio after a user gesture; resume on the first key press
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function tone({ freq, freqEnd = freq, duration = 0.1, type = 'square', volume = 0.12, delay = 0, at }) {
  if (muted) return;
  const ac = getAudio();
  if (!ac) return;
  const t = at !== undefined ? at : ac.currentTime + delay; // `at` = absolute audio-clock time
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 1), t + duration);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start(t);
  osc.stop(t + duration + 0.02);
}

const SFX = {
  jump:        () => tone({ freq: 300, freqEnd: 800, duration: 0.12 }),
  sprint:      () => tone({ freq: 180, freqEnd: 520, duration: 0.18, type: 'sawtooth', volume: 0.08 }),
  enemyKill:   () => tone({ freq: 700, freqEnd: 120, duration: 0.15 }),
  orangeBreak: () => { tone({ freq: 500, freqEnd: 90, duration: 0.2, type: 'sawtooth', volume: 0.1 });
                       tone({ freq: 900, freqEnd: 300, duration: 0.08, delay: 0.03 }); },
  hit:         () => tone({ freq: 160, freqEnd: 50, duration: 0.28, type: 'sawtooth', volume: 0.2 }),
  // Player shot: bright, high "pew"
  shoot:       () => tone({ freq: 1100, freqEnd: 500, duration: 0.07, type: 'square', volume: 0.07 }),
  // Enemy shot: lower, rougher "buzz" (rate-limited so a crowd of enemies isn't deafening)
  enemyShoot:  () => {
    const now = performance.now();
    if (now - lastEnemyShotSound < 90) return;
    lastEnemyShotSound = now;
    tone({ freq: 260, freqEnd: 130, duration: 0.1, type: 'sawtooth', volume: 0.05 });
  },
  heal:        () => { tone({ freq: 520, duration: 0.09 }); tone({ freq: 780, duration: 0.12, delay: 0.09 }); },
};

// --- Music: a looping chord progression whose tempo/intensity follows HP ---
// Stage 0 = 5 HP (calm), 1 = 4 HP, 2 = 3 HP, 3 = 2 HP or less
const MUSIC_BPM = [100, 122, 148, 178];
// Am - F - C - G, one bar (8 eighth-notes) each
const CHORDS = [
  { bass: 110.00, notes: [220.00, 261.63, 329.63] },
  { bass: 87.31,  notes: [174.61, 220.00, 261.63] },
  { bass: 130.81, notes: [261.63, 329.63, 392.00] },
  { bass: 98.00,  notes: [196.00, 246.94, 293.66] },
];
const ARP_PATTERN = [0, 1, 2, 1, 0, 1, 2, 1];
let musicOn = false;
let musicTimer = null;
let nextNoteTime = 0;
let musicStep = 0;

function musicStage() {
  return hp >= 5 ? 0 : hp === 4 ? 1 : hp === 3 ? 2 : 3;
}

function noiseAt(t, duration, volume) {
  if (muted) return;
  const ac = getAudio();
  if (!ac) return;
  const buffer = ac.createBuffer(1, Math.ceil(ac.sampleRate * duration), ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const src = ac.createBufferSource();
  const gain = ac.createGain();
  src.buffer = buffer;
  gain.gain.value = volume;
  src.connect(gain).connect(ac.destination);
  src.start(t);
}

function playMusicStep(step, t) {
  const stage = musicStage();
  const chord = CHORDS[Math.floor(step / 8) % CHORDS.length];
  const i = step % 8;

  // Arpeggio: soft triangle when calm, brighter square when tense, octave jumps at the top stage
  const octave = stage === 3 && i % 4 === 2 ? 2 : 1;
  tone({ freq: chord.notes[ARP_PATTERN[i]] * octave, duration: 0.14,
         type: stage === 0 ? 'triangle' : 'square', volume: stage === 0 ? 0.05 : 0.03, at: t });

  // Bass: on the beat, plus off-beats as it gets more tense
  if (i % 4 === 0) tone({ freq: chord.bass, duration: 0.32, type: 'triangle', volume: 0.09, at: t });
  else if (stage >= 1 && i % 2 === 0) tone({ freq: chord.bass, duration: 0.14, type: 'triangle', volume: 0.07, at: t });

  // Percussion ticks from stage 2 up
  if (stage >= 2 && i % 2 === 1) noiseAt(t, 0.04, 0.05);
  if (stage >= 3 && i % 2 === 0) noiseAt(t, 0.04, 0.04);
}

function scheduleMusic() {
  if (!audioCtx) return;
  // Look slightly ahead so notes are queued on the audio clock (steady timing)
  while (nextNoteTime < audioCtx.currentTime + 0.2) {
    playMusicStep(musicStep, nextNoteTime);
    nextNoteTime += 60 / MUSIC_BPM[musicStage()] / 2; // eighth-note length at the current tempo
    musicStep = (musicStep + 1) % (CHORDS.length * 8);
  }
}

function startMusic() {
  if (musicOn) return;
  const ac = getAudio();
  if (!ac) return;
  musicOn = true;
  musicStep = 0;
  nextNoteTime = ac.currentTime + 0.1;
  musicTimer = setInterval(scheduleMusic, 25);
}

function stopMusic() {
  musicOn = false;
  clearInterval(musicTimer);
}

// Slow, sad descending line over a low drone
function playDefeatMusic() {
  const ac = getAudio();
  if (!ac) return;
  const t0 = ac.currentTime + 0.1;
  const line = [[440, 0.45], [392, 0.45], [349.23, 0.45], [329.63, 0.45], [293.66, 0.6], [220, 1.6]];
  let t = t0;
  for (const [freq, len] of line) {
    tone({ freq, freqEnd: freq * 0.97, duration: len, type: 'sawtooth', volume: 0.07, at: t });
    t += len;
  }
  tone({ freq: 110, duration: t - t0, type: 'triangle', volume: 0.1, at: t0 });
  tone({ freq: 82.41, duration: 1.8, type: 'triangle', volume: 0.1, at: t - 0.2 });
}

// --- Input ---
const keys = {};
window.addEventListener('keydown', e => {
  // While typing a name on the game-over screen, keys are text input only (so R/M/etc. don't trigger actions)
  if (gameOver && scoreState === 'name') {
    e.preventDefault();
    handleNameInput(e);
    return;
  }
  keys[e.code] = true;
  getAudio(); // unlock audio on the first key press
  if (e.code === 'KeyM' && !e.repeat) muted = !muted;
  if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !e.repeat && started && !gameOver) SFX.sprint();
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  if (e.code === 'Space' && !e.repeat) startJump();
  if (e.code === 'KeyR' && gameOver && scoreState === 'board') restart();
  if (e.code === 'Enter' && !started) {
    if (showLogo) showLogo = false; // logo -> how to play
    else { started = true; startMusic(); } // how to play -> game
  }
});
window.addEventListener('keyup', e => { keys[e.code] = false; });

// --- Entities ---
const player = {
  x: canvas.width / 2,
  y: canvas.height / 2,
  size: 28,
  speed: 220, // pixels per second
  color: '#3b82f6',
  facing: { x: 0, y: 1 }, // last movement direction (starts facing down)
  jump: null,             // active jump: { dx, dy, remaining }
};

const JUMP_DISTANCE = player.size * 2; // two block widths
const JUMP_DURATION = 0.12;            // seconds

const JUMP_MARKER_LIFETIME = 0.5; // seconds the block left behind stays
const jumpMarkers = [];

// Jumps are limited: up to MAX_JUMPS stored, one comes back every JUMP_REGEN_TIME seconds
const MAX_JUMPS = 3;
const JUMP_REGEN_TIME = 2;
let jumpCharges = MAX_JUMPS;
let jumpRegenTimer = 0;

function startJump() {
  if (player.jump || gameOver || !started || jumpCharges <= 0) return;
  jumpCharges--;
  jumpMarkers.push({ x: player.x, y: player.y, age: 0 });
  SFX.jump();
  player.jump = { dx: player.facing.x, dy: player.facing.y, remaining: JUMP_DISTANCE };
}

// --- Sprint trail ---
const TRAIL_LIFETIME = 0.35;  // seconds for a ghost block to fade out
const TRAIL_INTERVAL = 0.03;  // seconds between ghost blocks
const trail = [];
let trailTimer = 0;

// --- Projectiles ---
const projectiles = [];
const PROJECTILE_SIZE = 10;
const PROJECTILE_SPEED = 500; // pixels per second

const FIRING_SPEED_MULT = 0.9;  // movement speed while firing (10% slower)
const SHOOT_COOLDOWN = 0.25; // seconds between shots while an arrow key is held
let shootTimer = 0;

function shoot(dirX, dirY) {
  SFX.shoot();
  projectiles.push({
    x: player.x,
    y: player.y,
    vx: dirX * PROJECTILE_SPEED,
    vy: dirY * PROJECTILE_SPEED,
  });
}

// --- Enemies ---
const MAX_ENEMIES = 100;
const ENEMY_SPAWN_INTERVAL = 2; // seconds between spawns
let spawnTimer = ENEMY_SPAWN_INTERVAL;
const ENEMY_SIZE = 28;
const ENEMY_CONTACT_DAMAGE = 1;
const ENEMY_SPEED = 80;
const ENEMY_PROJECTILE_SPEED = 300;
const AIM_ERROR = 0.5; // max aim error in radians (~29 degrees each side)
const ENEMY_SPRINT_PERIOD = 3;     // seconds between sprint starts
const ENEMY_SPRINT_DURATION = 1;   // seconds each sprint lasts
const ENEMY_SPRINT_MULT = 2;       // +100% speed while sprinting
const enemyTrail = [];
const enemyProjectiles = [];

// --- Game state ---
const MAX_HP = 5;
const HEALTH_SIZE = 20;
const HEALTH_SPAWN_INTERVAL = 10; // seconds
const HEALTH_AMOUNT = 1;
const ORANGE_SIZE = 56;            // full size (double the red enemies' 28px)
const ORANGE_GROW_TIME = 5;        // seconds to grow from the player's size to full size

const PURPLE_SIZE = ORANGE_SIZE * 2; // two orange blocks that touch merge into one of these
const PURPLE_DAMAGE = 3;
const ORANGE_TO_PURPLE_TIME = 10; // seconds an orange circle can stay before turning purple
const FLASH_TIME = 2;             // seconds of flashing before it turns purple
const PURPLE_TO_BLACK_TIME = 10;  // seconds a purple circle can stay before turning black (white on black)
const BLACK_GROW_RATE = 8;       // pixels of diameter per second, with no upper limit

// A purple circle that has been around too long
function isOverdue(o) {
  return o.purple && o.age >= PURPLE_TO_BLACK_TIME;
}

// Continuous drone while a black/white circle exists: starts low, rises as the largest one grows
const DRONE_BASE_FREQ = 50;   // Hz when it has just turned black
const DRONE_FREQ_PER_PX = 0.8; // Hz added per pixel of growth
const DRONE_MAX_FREQ = 200;
const DRONE_BASE_VOLUME = 0.006;     // barely there when it has just turned black
const DRONE_VOLUME_PER_PX = 0.00035; // volume added per pixel of growth (8px/s, so about 10s to reach the cap)
const DRONE_MAX_VOLUME = 0.035;
let drone = null; // { oscs, gain } while sounding

function stopDrone() {
  if (!drone) return;
  const t = audioCtx.currentTime;
  drone.gain.gain.setTargetAtTime(0, t, 0.05); // quick fade to avoid a click
  drone.oscs.forEach(o => o.stop(t + 0.3));
  drone = null;
}

// Called every frame (also on game over / mute, so the drone is switched off then)
function updateDrone() {
  let biggest = 0;
  if (started && !gameOver && !muted) {
    for (const o of orangeBlocks) if (isOverdue(o)) biggest = Math.max(biggest, orangeSize(o));
  }
  if (!biggest) { stopDrone(); return; }
  const ac = getAudio();
  if (!ac) return;
  const freq = Math.min(DRONE_MAX_FREQ, DRONE_BASE_FREQ + (biggest - PURPLE_SIZE) * DRONE_FREQ_PER_PX);
  if (!drone) {
    const gain = ac.createGain();
    gain.gain.value = 0;
    gain.connect(ac.destination);
    // two slightly detuned oscillators give a throbbing drone
    const oscs = [1, 1.015].map(detune => {
      const osc = ac.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = freq * detune;
      osc.connect(gain);
      osc.start();
      return osc;
    });
    drone = { oscs, gain };
  }
  const volume = Math.min(DRONE_MAX_VOLUME, DRONE_BASE_VOLUME + (biggest - PURPLE_SIZE) * DRONE_VOLUME_PER_PX);
  drone.gain.gain.setTargetAtTime(volume, ac.currentTime, 0.2);
  drone.oscs.forEach((osc, i) =>osc.frequency.setTargetAtTime(freq * (i ? 1.015 : 1), ac.currentTime, 0.1));
}
// the game loop pauses in a hidden tab, so silence the drone there
document.addEventListener('visibilitychange', () => { if (document.hidden) stopDrone(); });

function hazardColor(o) {
  if (isOverdue(o)) return backgroundForHp(hp) === '#000000' ? '#ffffff' : '#000000';
  // orange flashes white during its last seconds before turning purple
  const flashing = !o.purple && o.age >= ORANGE_TO_PURPLE_TIME - FLASH_TIME && Math.floor(o.age * 8) % 2 === 0;
  if (flashing) return '#ffffff';
  return o.purple ? '#a855f7' : '#f97316';
}

// Current size of an orange/purple block. Orange starts at the player's size and grows to
// ORANGE_SIZE; purple starts at the size of the bigger block it merged from and grows to PURPLE_SIZE.
function orangeSize(o) {
  const grow = Math.min(1, o.age / ORANGE_GROW_TIME);
  // a purple circle left too long (now black/white) keeps growing until removed
  if (isOverdue(o)) return PURPLE_SIZE + (o.age - PURPLE_TO_BLACK_TIME) * BLACK_GROW_RATE;
  if (o.purple) return o.startSize + (PURPLE_SIZE - o.startSize) * grow;
  return player.size + (ORANGE_SIZE - player.size) * grow;
}

// Orange and purple hazards are circles (diameter orangeSize).
// True if one touches the player's square.
function touchesPlayer(o) {
  // circle vs square: distance from the circle's centre to the nearest point of the square
  const half = player.size / 2;
  const dx = o.x - Math.max(player.x - half, Math.min(o.x, player.x + half));
  const dy = o.y - Math.max(player.y - half, Math.min(o.y, player.y + half));
  return Math.hypot(dx, dy) < orangeSize(o) / 2;
}

// If two orange circles touch, they merge into one purple block (at the older block's position)
function mergeOrangeBlocks() {
  for (let i = 0; i < orangeBlocks.length; i++) {
    const a = orangeBlocks[i];
    if (a.purple) continue;
    for (let j = i + 1; j < orangeBlocks.length; j++) {
      const b = orangeBlocks[j];
      if (b.purple) continue;
      if (Math.hypot(a.x - b.x, a.y - b.y) < (orangeSize(a) + orangeSize(b)) / 2) {
        const merged = { x: a.x, y: a.y, age: 0, purple: true, startSize: Math.max(orangeSize(a), orangeSize(b)) };
        if (lastOrange === a || lastOrange === b) lastOrange = merged;
        orangeBlocks[i] = merged;
        orangeBlocks.splice(j, 1);
        break;
      }
    }
  }
}
const ORANGE_SPAWN_INTERVAL = 5;   // seconds
const ORANGE_FIRST_SPAWN = 4;      // seconds until the first block appears
const ORANGE_DAMAGE = 2;
const MAX_ORANGE = 10;
const orangeBlocks = [];
let jumpedThisFrame = false;
const ORANGE_SPEEDUP = 2;          // seconds sooner the next spawn comes if the last block is uncleared
const ORANGE_JUMP_REWARD = 1;      // seconds cut from the spawn timer when you jump into one
let lastOrange = null; // the most recently spawned orange block
let orangeTimer = ORANGE_FIRST_SPAWN;
const healthPickups = [];
let healthTimer = HEALTH_SPAWN_INTERVAL;
const INVULN_TIME = 0.8; // seconds of invulnerability after being hit
let hp = MAX_HP;
let score = 0;
let invuln = 0;
let gameOver = false;
// --- Leaderboard (Supabase REST API, called straight from the browser) ---
// Paste your project's URL and *anon public* key here (never the service_role key).
const SUPABASE_URL = 'https://dlsculbrnzdonhfgcmgs.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Wxb9pZDklMQbAqlhfaeA7w_qVxd1VDN';
const leaderboardEnabled = !SUPABASE_URL.includes('YOUR-PROJECT') && !SUPABASE_KEY.includes('YOUR-ANON');
const MAX_SCORE = 100000;  // sanity cap (the database enforces the same limit)
const MAX_NAME_LENGTH = 10;

let scoreState = 'board';  // after game over: 'name' (typing a name) -> 'board' (showing top 10)
let playerName = '';
let leaderboard = [];
let boardStatus = 'idle';  // 'idle' | 'loading' | 'ready' | 'error' | 'disabled'

function loadName() {
  try { return localStorage.getItem('simplName') || ''; } catch (err) { return ''; }
}
function saveName(name) {
  try { localStorage.setItem('simplName', name); } catch (err) { /* storage can be blocked */ }
}

function supabaseHeaders(extra) {
  const headers = { apikey: SUPABASE_KEY };
  // Legacy anon keys are JWTs and also go in Authorization; the newer "sb_publishable_..." keys
  // are not JWTs and only go in the apikey header.
  if (SUPABASE_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  return Object.assign(headers, extra);
}

async function fetchLeaderboard() {
  if (!leaderboardEnabled) { boardStatus = 'disabled'; return; }
  boardStatus = 'loading';
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/scores?select=name,score&order=score.desc&limit=10`,
      { headers: supabaseHeaders() });
    if (!res.ok) throw new Error(res.status);
    leaderboard = await res.json();
    boardStatus = 'ready';
  } catch (err) {
    boardStatus = 'error';
  }
}

async function submitScore(name, value) {
  if (leaderboardEnabled) {
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/scores`, {
        method: 'POST',
        headers: supabaseHeaders({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
        body: JSON.stringify({ name, score: Math.min(value, MAX_SCORE) }),
      });
    } catch (err) { /* if it fails we still show the board below */ }
  }
  await fetchLeaderboard(); // show the board including the new score
}

// Typing a name on the game-over screen (called from the keydown handler)
function handleNameInput(e) {
  if (e.code === 'Enter') {
    const name = playerName.trim();
    if (!name) return;
    saveName(name);
    scoreState = 'board';
    submitScore(name, score);
  } else if (e.code === 'Escape') {
    scoreState = 'board';
    fetchLeaderboard();
  } else if (e.code === 'Backspace') {
    playerName = playerName.slice(0, -1);
  } else if (e.key.length === 1 && /[A-Za-z0-9 _-]/.test(e.key) && playerName.length < MAX_NAME_LENGTH) {
    playerName += e.key;
  }
}

let showLogo = true;  // logo screen comes first, then the how-to-play screen
let started = false;  // stays false until Enter is pressed on the how-to-play screen

function restart() {
  jumpCharges = MAX_JUMPS;
  jumpRegenTimer = 0;
  mouseAim.down = false;
  startMusic();
  scoreState = 'board';
  boardStatus = 'idle';
  leaderboard = [];
  hp = MAX_HP;
  score = 0;
  invuln = 0;
  gameOver = false;
  player.x = canvas.width / 2;
  player.y = canvas.height / 2;
  player.jump = null;
  projectiles.length = 0;
  trail.length = 0;
  jumpMarkers.length = 0;
  hitBlocks.length = 0;
  enemyTrail.length = 0;
  enemyProjectiles.length = 0;
  spawnTimer = ENEMY_SPAWN_INTERVAL;
  healthTimer = HEALTH_SPAWN_INTERVAL;
  healthPickups.length = 0;
  orangeBlocks.length = 0;
  lastOrange = null;
  orangeTimer = ORANGE_FIRST_SPAWN;
  walls.length = 0;
  wallTimer = WALL_SPAWN_INTERVAL;
  enemies.length = 0;
  enemies.push(makeEnemy());
}

// Pink blocks scattered around the player when hit (decorative, temporary)
const HIT_BLOCK_COUNT = 8;
const HIT_BLOCK_SPREAD = 50;    // max distance from the player, in pixels
const HIT_BLOCK_LIFETIME = 1;   // seconds before they vanish
const hitBlocks = [];

function spawnHitBlocks(color = '#f472b6') {
  for (let i = 0; i < HIT_BLOCK_COUNT; i++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = player.size / 2 + Math.random() * HIT_BLOCK_SPREAD;
    hitBlocks.push({
      x: player.x + Math.cos(angle) * dist,
      y: player.y + Math.sin(angle) * dist,
      size: 8 + Math.random() * 10,
      color,
      age: 0,
    });
  }
}

function overlaps(ax, ay, asize, bx, by, bsize) {
  const d = (asize + bsize) / 2;
  return Math.abs(ax - bx) < d && Math.abs(ay - by) < d;
}

function handleCollisions() {
  // Player shots destroy enemies
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    for (let j = enemies.length - 1; j >= 0; j--) {
      const e = enemies[j];
      if (overlaps(p.x, p.y, PROJECTILE_SIZE, e.x, e.y, ENEMY_SIZE)) {
        projectiles.splice(i, 1);
        enemies.splice(j, 1);
        score++;
        SFX.enemyKill();
        break;
      }
    }
  }

  // Health pickups heal the player (capped at MAX_HP)
  for (let i = healthPickups.length - 1; i >= 0; i--) {
    const h = healthPickups[i];
    if (overlaps(h.x, h.y, HEALTH_SIZE, player.x, player.y, player.size)) {
      healthPickups.splice(i, 1);
      hp = Math.min(MAX_HP, hp + HEALTH_AMOUNT);
      spawnHitBlocks('#86efac');
      SFX.heal();
    }
  }

  // Orange blocks: jumping into one destroys it harmlessly; otherwise it deals
  // damage on contact (unless invulnerable) and then disappears
  for (let i = orangeBlocks.length - 1; i >= 0; i--) {
    const o = orangeBlocks[i];
    if (!touchesPlayer(o)) continue;
    if (jumpedThisFrame) {
      score += isOverdue(o) ? 3 : o.purple ? 2 : 1; // black/white 3, purple 2, orange 1
      orangeBlocks.splice(i, 1);
      orangeTimer = Math.max(0, orangeTimer - ORANGE_JUMP_REWARD); // next spawn comes sooner
      SFX.orangeBreak();
    } else if (invuln <= 0) {
      orangeBlocks.splice(i, 1);
      hp -= o.purple ? PURPLE_DAMAGE : ORANGE_DAMAGE;
      invuln = INVULN_TIME;
      spawnHitBlocks();
      SFX.hit();
      if (hp <= 0) gameOver = true;
      break;
    }
  }

  // Touching a red enemy deals ENEMY_CONTACT_DAMAGE (the enemy stays; invulnerability
  // frames stop it from hitting every frame)
  if (invuln <= 0) {
    for (const e of enemies) {
      if (overlaps(e.x, e.y, ENEMY_SIZE, player.x, player.y, player.size)) {
        hp -= ENEMY_CONTACT_DAMAGE;
        invuln = INVULN_TIME;
        spawnHitBlocks();
        SFX.hit();
        if (hp <= 0) gameOver = true;
        break;
      }
    }
  }

  // Your own shots hurt you once they've bounced off a wall (1 damage)
  if (invuln <= 0) {
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      if (p.bounced && overlaps(p.x, p.y, PROJECTILE_SIZE, player.x, player.y, player.size)) {
        projectiles.splice(i, 1);
        hp--;
        invuln = INVULN_TIME;
        spawnHitBlocks();
        SFX.hit();
        if (hp <= 0) gameOver = true;
        break;
      }
    }
  }

  // Enemy shots damage the player (brief invulnerability after a hit)
  if (invuln <= 0) {
    for (let i = enemyProjectiles.length - 1; i >= 0; i--) {
      const p = enemyProjectiles[i];
      if (overlaps(p.x, p.y, PROJECTILE_SIZE, player.x, player.y, player.size)) {
        enemyProjectiles.splice(i, 1);
        hp--;
        invuln = INVULN_TIME;
        spawnHitBlocks();
        SFX.hit();
        if (hp <= 0) gameOver = true;
        break;
      }
    }
  }
}

function randomDirection() {
  const angle = Math.random() * Math.PI * 2;
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

function makeEnemy() {
  const half = ENEMY_SIZE / 2;
  let x, y;
  // Spawn at least 200px away from the player
  do {
    x = half + Math.random() * (canvas.width - ENEMY_SIZE);
    y = half + Math.random() * (canvas.height - ENEMY_SIZE);
  } while (Math.hypot(x - player.x, y - player.y) < 200 || hitsWall(x, y, ENEMY_SIZE));
  return {
    x, y,
    dir: randomDirection(),
    sprintClock: Math.random() * ENEMY_SPRINT_PERIOD, // staggered so they don't all sprint together
    trailTimer: 0,
    turnTimer: 1 + Math.random() * 2,   // seconds until next direction change
    shootTimer: 1 + Math.random() * 2,  // seconds until next shot
  };
}

const enemies = [makeEnemy()];

function updateEnemies(dt) {
  const half = ENEMY_SIZE / 2;
  for (const e of enemies) {
    e.turnTimer -= dt;
    if (e.turnTimer <= 0) {
      e.dir = randomDirection();
      e.turnTimer = 1 + Math.random() * 2;
    }

    // Sprint for ENEMY_SPRINT_DURATION seconds out of every ENEMY_SPRINT_PERIOD
    e.sprintClock += dt;
    const sprinting = e.sprintClock % ENEMY_SPRINT_PERIOD < ENEMY_SPRINT_DURATION;
    e.sprinting = sprinting;

    const speed = ENEMY_SPEED * (sprinting ? ENEMY_SPRINT_MULT : 1);
    // enemies bounce off walls too (unless a wall appeared on top of them: then they walk out)
    const inWall = hitsWall(e.x, e.y, ENEMY_SIZE);
    const nx = e.x + e.dir.x * speed * dt;
    if (!inWall && hitsWall(nx, e.y, ENEMY_SIZE)) e.dir.x *= -1; else e.x = nx;
    const ny = e.y + e.dir.y * speed * dt;
    if (!inWall && hitsWall(e.x, ny, ENEMY_SIZE)) e.dir.y *= -1; else e.y = ny;

    // Fading ghost blocks while sprinting
    e.trailTimer -= dt;
    if (sprinting && e.trailTimer <= 0) {
      enemyTrail.push({ x: e.x, y: e.y, age: 0 });
      e.trailTimer = TRAIL_INTERVAL;
    }

    // Bounce off the canvas edges
    if (e.x < half || e.x > canvas.width - half) {
      e.dir.x *= -1;
      e.x = Math.min(canvas.width - half, Math.max(half, e.x));
    }
    if (e.y < half || e.y > canvas.height - half) {
      e.dir.y *= -1;
      e.y = Math.min(canvas.height - half, Math.max(half, e.y));
    }

    // Aim at the player, but with a random error so shots often miss
    e.shootTimer -= dt;
    // (enemies can't shoot while sprinting, like the player)
    if (e.shootTimer <= 0 && !sprinting) {
      const angle = Math.atan2(player.y - e.y, player.x - e.x) + (Math.random() * 2 - 1) * AIM_ERROR;
      SFX.enemyShoot();
      enemyProjectiles.push({
        x: e.x,
        y: e.y,
        vx: Math.cos(angle) * ENEMY_PROJECTILE_SPEED,
        vy: Math.sin(angle) * ENEMY_PROJECTILE_SPEED,
      });
      e.shootTimer = 1.5 + Math.random() * 2;
    }
  }
}

// --- Update ---
function moveProjectiles(list, dt, bounce = false) {
  const r = PROJECTILE_SIZE / 2;
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    // advance in small steps so fast shots can't tunnel through a wall
    const steps = Math.max(1, Math.ceil(Math.hypot(p.vx, p.vy) * dt / 4));
    let blocked = false;
    for (let s = 0; s < steps && !blocked; s++) {
      const nx = p.x + p.vx * dt / steps;
      const ny = p.y + p.vy * dt / steps;
      if (!hitsWall(nx, ny, PROJECTILE_SIZE)) {
        p.x = nx;
        p.y = ny;
      } else if (!bounce || hitsWall(p.x, p.y, PROJECTILE_SIZE)) {
        blocked = true; // doesn't bounce, or a wall appeared on top of it
      } else {
        // reflect off whichever side was hit (both, if it clipped a corner)
        const hitX = hitsWall(nx, p.y, PROJECTILE_SIZE);
        const hitY = hitsWall(p.x, ny, PROJECTILE_SIZE);
        if (hitX || !hitY) p.vx *= -1;
        if (hitY || !hitX) p.vy *= -1;
        p.bounced = true; // a bounced shot can hurt the player
      }
    }
    if (blocked || p.x < -r || p.x > canvas.width + r || p.y < -r || p.y > canvas.height + r) {
      list.splice(i, 1);
    }
  }
}

function update(dt) {
  if (gameOver || !started) return;
  invuln = Math.max(0, invuln - dt);
  jumpedThisFrame = !!player.jump; // still counts on the dash's final frame

  // Regenerate one jump every JUMP_REGEN_TIME seconds while below the cap
  if (jumpCharges < MAX_JUMPS) {
    jumpRegenTimer += dt;
    if (jumpRegenTimer >= JUMP_REGEN_TIME) {
      jumpRegenTimer -= JUMP_REGEN_TIME;
      jumpCharges++;
    }
  } else {
    jumpRegenTimer = 0;
  }

  let dx = 0, dy = 0;
  if (keys.KeyA) dx -= 1;
  if (keys.KeyD) dx += 1;
  if (keys.KeyW) dy -= 1;
  if (keys.KeyS) dy += 1;

  // The on-screen analog stick overrides the keys (its length 0..1 scales the speed)
  const usingStick = analog.x !== 0 || analog.y !== 0;
  if (usingStick) { dx = analog.x; dy = analog.y; }

  // Arrow keys shoot in their direction (hold to keep firing)
  let sx = 0, sy = 0;
  if (keys.ArrowLeft) sx -= 1;
  if (keys.ArrowRight) sx += 1;
  if (keys.ArrowUp) sy -= 1;
  if (keys.ArrowDown) sy += 1;
  // Holding the left mouse button aims at the cursor (overrides the arrow keys)
  if (mouseAim.down) { sx = mouseAim.x - player.x; sy = mouseAim.y - player.y; }
  // The on-screen aim stick overrides the arrow keys and can aim in any direction
  if (aim.x !== 0 || aim.y !== 0) { sx = aim.x; sy = aim.y; }
  shootTimer = Math.max(0, shootTimer - dt);
  const sprinting = keys.ShiftLeft || keys.ShiftRight;
  if ((sx || sy) && shootTimer <= 0 && !sprinting) {
    const len = Math.hypot(sx, sy);
    shoot(sx / len, sy / len);
    shootTimer = SHOOT_COOLDOWN;
  }

  // Normalize so diagonal key movement isn't faster (the stick is already limited to length 1)
  if (dx && dy && !usingStick) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }

  // Facing is always a unit vector, so the jump distance doesn't depend on how far the stick is pushed
  if (dx || dy) {
    const len = Math.hypot(dx, dy);
    player.facing = { x: dx / len, y: dy / len };
  }

  // Jump: quick burst forward in the facing direction
  let jx = 0, jy = 0;
  if (player.jump) {
    const step = Math.min(player.jump.remaining, (JUMP_DISTANCE / JUMP_DURATION) * dt);
    jx = player.jump.dx * step;
    jy = player.jump.dy * step;
    player.jump.remaining -= step;
    if (player.jump.remaining <= 0) player.jump = null;
  }

  // Holding Shift gives a 50% speed boost (but disables shooting, see above)
  // Holding fire (arrow keys or the aim stick) makes the player 10% slower
  const firing = (sx || sy) && !sprinting;
  const speed = player.speed * (sprinting ? 1.5 : 1) * (firing ? FIRING_SPEED_MULT : 1);

  const half = player.size / 2;
  updateWalls(dt);
  movePlayer(dx * speed * dt + jx, dy * speed * dt + jy);

  for (let i = hitBlocks.length - 1; i >= 0; i--) {
    hitBlocks[i].age += dt;
    if (hitBlocks[i].age >= HIT_BLOCK_LIFETIME) hitBlocks.splice(i, 1);
  }

  for (let i = jumpMarkers.length - 1; i >= 0; i--) {
    jumpMarkers[i].age += dt;
    if (jumpMarkers[i].age >= JUMP_MARKER_LIFETIME) jumpMarkers.splice(i, 1);
  }

  // Sprint trail: drop a ghost block while sprinting and moving, fade old ones
  trailTimer -= dt;
  if (sprinting && (dx || dy) && trailTimer <= 0) {
    trail.push({ x: player.x, y: player.y, age: 0 });
    trailTimer = TRAIL_INTERVAL;
  }
  for (let i = trail.length - 1; i >= 0; i--) {
    trail[i].age += dt;
    if (trail[i].age >= TRAIL_LIFETIME) trail.splice(i, 1);
  }

  // Move projectiles and remove those that leave the canvas
  moveProjectiles(projectiles, dt, true); // the player's shots bounce off walls
  updateEnemies(dt);
  for (let i = enemyTrail.length - 1; i >= 0; i--) {
    enemyTrail[i].age += dt;
    if (enemyTrail[i].age >= TRAIL_LIFETIME) enemyTrail.splice(i, 1);
  }
  moveProjectiles(enemyProjectiles, dt);

  // Spawn a new enemy every ENEMY_SPAWN_INTERVAL seconds, up to MAX_ENEMIES alive
  spawnTimer -= dt;
  if (spawnTimer <= 0) {
    spawnTimer = ENEMY_SPAWN_INTERVAL;
    if (enemies.length < MAX_ENEMIES) enemies.push(makeEnemy());
  }

  // Orange blocks grow from the player's size to full size
  for (const o of orangeBlocks) {
    o.age += dt;
    // An orange circle left too long turns purple, straight away at the full purple size
    if (!o.purple && o.age >= ORANGE_TO_PURPLE_TIME) {
      o.purple = true;
      o.startSize = PURPLE_SIZE;
      o.age = 0; // restart the clock: it now counts time spent as a purple circle
    }
  }
  mergeOrangeBlocks();

  // Spawn an orange block at a random spot (at least 150px from the player)
  orangeTimer -= dt;
  if (orangeTimer <= 0) {
    // Only the most recently spawned block matters: if it's still on the field,
    // the next spawn comes ORANGE_SPEEDUP seconds sooner (not cumulative)
    const uncleared = lastOrange && orangeBlocks.includes(lastOrange);
    orangeTimer = uncleared ? ORANGE_SPAWN_INTERVAL - ORANGE_SPEEDUP : ORANGE_SPAWN_INTERVAL;
    if (orangeBlocks.length < MAX_ORANGE) {
      let x, y;
      do {
        x = ORANGE_SIZE / 2 + Math.random() * (canvas.width - ORANGE_SIZE);
        y = ORANGE_SIZE / 2 + Math.random() * (canvas.height - ORANGE_SIZE);
      } while (Math.hypot(x - player.x, y - player.y) < 150);
      lastOrange = { x, y, age: 0 };
      orangeBlocks.push(lastOrange);
    }
  }

  // Spawn a health pickup at a random spot every HEALTH_SPAWN_INTERVAL seconds
  healthTimer -= dt;
  if (healthTimer <= 0) {
    healthTimer = HEALTH_SPAWN_INTERVAL;
    const margin = HEALTH_SIZE / 2;
    healthPickups.push({
      x: margin + Math.random() * (canvas.width - HEALTH_SIZE),
      y: margin + Math.random() * (canvas.height - HEALTH_SIZE),
    });
  }

  handleCollisions();

  // Lost: stop the game music and play the defeat tune
  if (gameOver) {
    stopMusic();
    playDefeatMusic();
    // Ask for a name if there's a leaderboard and a score worth posting, else just show the board
    playerName = loadName();
    if (leaderboardEnabled && score > 0) {
      scoreState = 'name';
    } else {
      scoreState = 'board';
      fetchLeaderboard();
    }
  }
}

// --- Draw ---
function drawGrid() {
  ctx.strokeStyle = 'rgba(0,0,0,0.2)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= canvas.width; x += TILE) {
    ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, canvas.height); ctx.stroke();
  }
  for (let y = 0; y <= canvas.height; y += TILE) {
    ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(canvas.width, y + 0.5); ctx.stroke();
  }
}

// Background colour by HP: green at full health, then purple, yellow, light red, black
const HP_BACKGROUNDS = {
  5: '#2d4a2b', // green (the original background)
  4: '#5b3a8c', // purple
  3: '#a89a2e', // yellow
  2: '#d9776f', // light red
  1: '#000000', // black
};

function backgroundForHp(value) {
  return HP_BACKGROUNDS[Math.max(1, Math.min(MAX_HP, value))];
}

// --- Arcade styling helpers (kept cheap: plain rectangles, plus one pre-rendered overlay) ---
// A bevelled "pixel" block: light top/left edge, dark bottom/right edge
function drawBlock(x, y, size, color) {
  const l = x - size / 2, t = y - size / 2;
  const b = Math.max(2, Math.round(size / 8));
  ctx.fillStyle = color;
  ctx.fillRect(l, t, size, size);
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.fillRect(l, t, size, b);
  ctx.fillRect(l, t + b, b, size - b);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(l + b, t + size - b, size - b, b);
  ctx.fillRect(l + size - b, t + b, b, size - 2 * b);
}

// CRT look: faint scanlines and darkened corners, rendered once and stamped over each frame
const crtOverlay = document.createElement('canvas');
crtOverlay.width = canvas.width;
crtOverlay.height = canvas.height;
{
  const c = crtOverlay.getContext('2d');
  c.fillStyle = 'rgba(0,0,0,0.12)';
  for (let y = 0; y < canvas.height; y += 4) c.fillRect(0, y, canvas.width, 2);
  const g = c.createRadialGradient(400, 300, 220, 400, 300, 520);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.45)');
  c.fillStyle = g;
  c.fillRect(0, 0, canvas.width, canvas.height);
}

// Pixel-art heart used for the HP display
const HEART = ['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'];
function drawHeart(x, y, color) {
  ctx.fillStyle = color;
  HEART.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) if (row[c] === '#') ctx.fillRect(x + c * 3, y + r * 3, 3, 3);
  });
}

function drawHud() {
  ctx.fillStyle = 'rgba(0,0,0,0.55)'; // dark plates keep the HUD readable on every background
  ctx.fillRect(8, 8, MAX_HP * 26 + 8, 28);
  ctx.fillRect(canvas.width - 158, 8, 150, 28);
  for (let i = 0; i < MAX_HP; i++) drawHeart(15 + i * 26, 13, i < hp ? '#ff4d6d' : '#4b4b57');
  // Jump charges under the hearts; the next one fills up as it regenerates
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(8, 40, MAX_JUMPS * 26 + 8, 16);
  for (let i = 0; i < MAX_JUMPS; i++) {
    const fill = i < jumpCharges ? 1 : i === jumpCharges ? jumpRegenTimer / JUMP_REGEN_TIME : 0;
    ctx.fillStyle = '#4b4b57';
    ctx.fillRect(15 + i * 26, 44, 21, 8);
    ctx.fillStyle = i < jumpCharges ? '#67e8f9' : '#2f7f8c';
    ctx.fillRect(15 + i * 26, 44, 21 * fill, 8);
  }
  ctx.fillStyle = '#ffe066';
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`SCORE ${String(score).padStart(5, '0')}`, canvas.width - 18, 23);
}

function draw() {
  ctx.fillStyle = backgroundForHp(hp);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawGrid();
  for (const o of orangeBlocks) {
    ctx.fillStyle = hazardColor(o);
    const s = orangeSize(o);
    // orange fades in from fully transparent to solid while it grows; purple is always solid
    ctx.globalAlpha = o.purple ? 1 : Math.min(1, o.age / ORANGE_GROW_TIME);
    ctx.beginPath();
    ctx.arc(o.x, o.y, s / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.45)'; // bright rim (fades with the circle)
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  for (const w of walls) {
    // glowing barrier: soft cyan halo around a white core
    ctx.fillStyle = 'rgba(103,232,249,0.35)';
    ctx.fillRect(w.x - w.w / 2 - 3, w.y - w.h / 2 - 3, w.w + 6, w.h + 6);
    ctx.fillStyle = '#e0fbff';
    ctx.fillRect(w.x - w.w / 2, w.y - w.h / 2, w.w, w.h);
  }

  for (const h of healthPickups) {
    drawBlock(h.x, h.y, HEALTH_SIZE, '#4ade80');
    ctx.fillStyle = '#fff'; // medic cross
    ctx.fillRect(h.x - 2, h.y - 6, 4, 12);
    ctx.fillRect(h.x - 6, h.y - 2, 12, 4);
  }

  // Fading ghost blocks behind the player
  ctx.fillStyle = '#f2c14e';
  for (const t of trail) {
    ctx.globalAlpha = 0.5 * (1 - t.age / TRAIL_LIFETIME);
    ctx.fillRect(t.x - player.size / 2, t.y - player.size / 2, player.size, player.size);
  }
  ctx.globalAlpha = 1;

  // Block left behind where the player jumped from
  ctx.fillStyle = player.color;
  for (const m of jumpMarkers) {
    ctx.fillRect(m.x - player.size / 2, m.y - player.size / 2, player.size, player.size);
  }

  // Pink blocks scattered by a hit, fading out
  for (const b of hitBlocks) {
    ctx.fillStyle = b.color;
    ctx.globalAlpha = 1 - b.age / HIT_BLOCK_LIFETIME;
    ctx.fillRect(b.x - b.size / 2, b.y - b.size / 2, b.size, b.size);
  }
  ctx.globalAlpha = 1;

  // Blink while invulnerable after a hit
  if (invuln <= 0 || Math.floor(invuln * 12) % 2 === 0) {
    // Light blue while jumping / holding Space, yellow while sprinting
    drawBlock(player.x, player.y, player.size, (player.jump || keys.Space) ? '#93c5fd'
      : (keys.ShiftLeft || keys.ShiftRight) ? '#f2c14e'
      : player.color);
    // eyes look the way the player is facing
    ctx.fillStyle = '#0b0b10';
    const fx = player.facing.x * 3, fy = player.facing.y * 3;
    ctx.fillRect(player.x - 7 + fx, player.y - 4 + fy, 4, 6);
    ctx.fillRect(player.x + 3 + fx, player.y - 4 + fy, 4, 6);
  }

  ctx.fillStyle = '#93c5fd';
  for (const p of projectiles) {
    ctx.fillRect(p.x - PROJECTILE_SIZE / 2, p.y - PROJECTILE_SIZE / 2, PROJECTILE_SIZE, PROJECTILE_SIZE);
  }

  ctx.fillStyle = '#dc2626';
  for (const t of enemyTrail) {
    ctx.globalAlpha = 0.5 * (1 - t.age / TRAIL_LIFETIME);
    ctx.fillRect(t.x - ENEMY_SIZE / 2, t.y - ENEMY_SIZE / 2, ENEMY_SIZE, ENEMY_SIZE);
  }
  ctx.globalAlpha = 1;
  for (const e of enemies) {
    drawBlock(e.x, e.y, ENEMY_SIZE, '#dc2626');
    ctx.fillStyle = '#ffe066'; // angry slanted eyes
    ctx.fillRect(e.x - 8, e.y - 6, 4, 3);
    ctx.fillRect(e.x - 5, e.y - 3, 3, 3);
    ctx.fillRect(e.x + 4, e.y - 6, 4, 3);
    ctx.fillRect(e.x + 2, e.y - 3, 3, 3);
  }

  ctx.fillStyle = '#f87171';
  for (const p of enemyProjectiles) {
    ctx.fillRect(p.x - PROJECTILE_SIZE / 2, p.y - PROJECTILE_SIZE / 2, PROJECTILE_SIZE, PROJECTILE_SIZE);
  }

  ctx.drawImage(crtOverlay, 0, 0);
  drawHud();

  if (gameOver) {
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawGameOverScreen();
  }

  if (!started) {
    if (showLogo) drawLogo();
    else drawIntro();
    ctx.drawImage(crtOverlay, 0, 0);
  }
}

// --- Logo screen ---
// 5-wide pixel font: 8 rows (2 for ascenders, 5 x-height, 1 for descenders)
const LOGO_GLYPHS = {
  c: ['.....', '.....', '.####', '#....', '#....', '#....', '.####', '.....'],
  o: ['.....', '.....', '.###.', '#...#', '#...#', '#...#', '.###.', '.....'],
  n: ['.....', '.....', '####.', '#...#', '#...#', '#...#', '#...#', '.....'],
  t: ['.....', '.#...', '####.', '.#...', '.#...', '.#..#', '..##.', '.....'],
  a: ['.....', '.....', '.###.', '....#', '.####', '#...#', '.####', '.....'],
  i: ['..#..', '.....', '.##..', '..#..', '..#..', '..#..', '.###.', '.....'],
  m: ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#.#.#', '#.#.#', '.....'],
  e: ['.....', '.....', '.###.', '#...#', '#####', '#....', '.####', '.....'],
};
const LOGO_COLORS = ['#3b82f6', '#f2c14e', '#dc2626', '#f97316', '#86efac'];

function drawLogo() {
  ctx.fillStyle = '#0b0b10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const word = 'containment';
  const cell = 11;
  const letterW = 5 * cell, gap = cell;
  const totalW = word.length * letterW + (word.length - 1) * gap;
  const x0 = Math.round((canvas.width - totalW) / 2);
  const y0 = 170;

  // Two passes: blocky drop shadow first, then the coloured letters
  for (const pass of ['shadow', 'color']) {
    for (let li = 0; li < word.length; li++) {
      const glyph = LOGO_GLYPHS[word[li]];
      const ox = x0 + li * (letterW + gap);
      ctx.fillStyle = pass === 'shadow' ? 'rgba(255,255,255,0.12)' : LOGO_COLORS[li % LOGO_COLORS.length];
      const off = pass === 'shadow' ? cell / 2 : 0;
      for (let r = 0; r < glyph.length; r++) {
        for (let c = 0; c < glyph[r].length; c++) {
          if (glyph[r][c] === '#') ctx.fillRect(ox + c * cell + off, y0 + r * cell + off, cell, cell);
        }
      }
    }
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#888';
  ctx.font = '16px monospace';
  ctx.fillText('a tiny top-down block shooter', canvas.width / 2, y0 + 8 * cell + 50);

  // Build stamp: lets you check the phone is running the latest uploaded files (not a cached copy)
  ctx.textAlign = 'right';
  ctx.fillStyle = '#555';
  ctx.font = '12px monospace';
  ctx.fillText('build 23', canvas.width - 10, canvas.height - 12);
  ctx.textAlign = 'center';

  // Blinking prompt
  if (Math.floor(performance.now() / 500) % 2 === 0) {
    ctx.fillStyle = '#f2c14e';
    ctx.font = 'bold 22px monospace';
    ctx.fillText(touchUI ? 'Tap to start' : 'Press Enter', canvas.width / 2, canvas.height - 70);
  }
}

// --- Game over screen: name entry, then the top-10 leaderboard ---
function drawGameOverScreen() {
  const cx = canvas.width / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 48px monospace';
  ctx.fillStyle = '#ff4d6d';
  ctx.fillText('GAME OVER', cx, 60);
  ctx.fillStyle = '#fff';
  ctx.font = '20px sans-serif';
  ctx.fillText(`Score: ${score}`, cx, 105);

  if (scoreState === 'name') {
    ctx.fillText('Enter your name for the leaderboard:', cx, 235);
    ctx.strokeStyle = '#f2c14e';
    ctx.lineWidth = 2;
    ctx.strokeRect(cx - 130, 265, 260, 46);
    ctx.fillStyle = '#f2c14e';
    ctx.font = 'bold 24px monospace';
    const cursor = Math.floor(performance.now() / 500) % 2 === 0 ? '_' : ' ';
    ctx.fillText(playerName + cursor, cx, 289);
    ctx.fillStyle = '#aaa';
    ctx.font = '16px sans-serif';
    ctx.fillText(touchUI ? 'Tap anywhere to type your name' : 'Enter to submit  ·  Esc to skip', cx, 345);
    return;
  }

  ctx.fillStyle = '#f2c14e';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('Top 10', cx, 150);

  ctx.font = '18px monospace';
  if (boardStatus === 'ready' && leaderboard.length > 0) {
    leaderboard.forEach((row, i) => {
      const y = 188 + i * 29;
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.fillText(`${String(i + 1).padStart(2)}. ${row.name}`, cx - 150, y);
      ctx.textAlign = 'right';
      ctx.fillText(String(row.score), cx + 150, y);
    });
  } else {
    const msg = { loading: 'Loading...', error: 'Leaderboard unavailable', disabled: 'Leaderboard not set up',
                  ready: 'No scores yet', idle: '' }[boardStatus];
    ctx.fillStyle = '#aaa';
    ctx.fillText(msg, cx, 300);
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ctx.font = '20px sans-serif';
  ctx.fillText(touchUI ? 'Tap to restart' : 'Press R to restart', cx, 545);
}

// --- Intro screen ---
function drawIntro() {
  ctx.fillStyle = 'rgba(0,0,0,0.88)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 30px monospace';
  ctx.fillStyle = '#ffe066';
  ctx.fillText('HOW TO PLAY', canvas.width / 2, 30);

  ctx.font = '15px sans-serif';
  ctx.fillStyle = '#ccc';
  ctx.fillText(touchUI
    ? 'Move: left stick  ·  Shoot: right stick  ·  Jump (3, +1 per 2s) & Sprint: buttons'
    : 'Move: WASD  ·  Shoot: arrows or mouse  ·  Jump: Space (3, +1 per 2s)  ·  Sprint: Shift (no shooting)',
    canvas.width / 2, 66);

  // icon: draws a small example of the obstacle, centred at (55, y)
  const sections = [
    { icon: y => drawSquareIcon('#dc2626', y, 28), title: 'Red enemies (1 point)',
      lines: ['Shoot them or they pile up. They spawn, shoot and sprint.',
              'Their shots, or touching them, cost 1 HP.'] },
    { icon: y => drawCircleIcon('#f97316', y, 18), title: 'Orange circles (1 point)',
      lines: ['Jump into one to destroy it. Touching it otherwise costs 2 HP. They fade in and grow.',
              'Two that touch merge into purple. After 10s one flashes and turns purple.'] },
    { icon: y => drawCircleIcon('#a855f7', y, 24), title: 'Purple circles (2 points)',
      lines: ['Bigger, and costs 3 HP. Jump into it to destroy it.',
              'After 10s it turns black.'] },
    { icon: y => drawCircleIcon('#000000', y, 28, '#ffffff'), title: 'Black circles (3 points)',
      lines: ['Costs 3 HP and keeps growing until you jump into it.',
              'It shows as white when the background is black (1 HP).'] },
    { icon: y => { ctx.fillStyle = '#d1d5db'; ctx.fillRect(25, y - 4, 60, 8); }, title: 'Impassable lines',
      lines: ['Appear for 5s across the whole screen. You cannot cross them, even by jumping.',
              'Your shots bounce off, and a bounced shot costs you 1 HP.'] },
    { icon: y => drawSquareIcon('#86efac', y, 20), title: 'Green blocks (health)',
      lines: ['Restore 1 HP, up to a maximum of 5.',
              'The background colour shows how much HP you have left.'] },
  ];

  let y = 108;
  for (const s of sections) {
    s.icon(y + 12);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText(s.title, 105, y - 6);
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#ccc';
    s.lines.forEach((line, i) => ctx.fillText(line, 105, y + 16 + i * 19));
    y += 74;
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#f2c14e';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText(touchUI ? 'Tap to start' : 'Press Enter to start', canvas.width / 2, canvas.height - 25);
}

function drawSquareIcon(color, y, size) {
  ctx.fillStyle = color;
  ctx.fillRect(55 - size / 2, y - size / 2, size, size);
}

function drawCircleIcon(color, y, radius, outline) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(55, y, radius, 0, Math.PI * 2);
  ctx.fill();
  if (outline) { // so a black circle shows up on the dark screen
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

// --- Touch controls: on-screen buttons beside the canvas (see index.html) ---
// Each button just fires the same keydown/keyup events as the keyboard, so all game logic is reused.
if (touchUI) document.body.classList.add('touch');

function sendKey(type, code) {
  window.dispatchEvent(new KeyboardEvent(type, { code, key: code }));
}

// Tracks one finger (or the mouse) pressing on `el`: calls start(point) on press, move(point) while it
// slides (even outside the element), and end() on release. `point` has clientX/clientY.
// Fingers use touch events, which every phone browser delivers reliably for drags; mouse/pen use pointer events.
function trackPress(el, { start, move, end }) {
  let activeId = null; // touch identifier, or 'mouse' while a mouse/pen press is active
  const finish = () => {
    if (activeId === null) return;
    activeId = null;
    if (end) end();
  };

  el.addEventListener('touchstart', e => {
    e.preventDefault(); // no scrolling/zooming/synthetic mouse events from this touch
    if (activeId !== null) return;
    const t = e.changedTouches[0];
    activeId = t.identifier;
    start(t);
  }, { passive: false });
  el.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) if (t.identifier === activeId && move) move(t);
  }, { passive: false });
  const lift = e => {
    for (const t of e.changedTouches) if (t.identifier === activeId) finish();
  };
  el.addEventListener('touchend', lift);
  el.addEventListener('touchcancel', lift);

  // Mouse / pen (desktop testing); touch pointers are skipped because touch events handle them above
  el.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    if (activeId !== null) return;
    activeId = 'mouse';
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
    start(e);
  });
  el.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' && activeId === 'mouse' && move) move(e);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    el.addEventListener(type, e => { if (e.pointerType !== 'touch' && activeId === 'mouse') finish(); });
  }
  el.addEventListener('contextmenu', e => e.preventDefault());
}

for (const el of document.querySelectorAll('[data-keys]')) {
  const codes = el.dataset.keys.split(',');
  trackPress(el, {
    start: () => { el.classList.add('down'); codes.forEach(c => sendKey('keydown', c)); },
    end:   () => { el.classList.remove('down'); codes.forEach(c => sendKey('keyup', c)); },
  });
}

// Analog sticks: hold inside the circle and slide in any direction without lifting.
// The stick writes its value into `target` ({x, y}): direction from the centre, length 0..1.
const STICK_DEADZONE = 0.15; // fraction of the radius with no input
const STICK_FULL = 0.85;     // fraction of the radius at which full length (1) is reached

function makeStick(stickEl, knobEl, target) {
  function update(e) {
    const r = stickEl.getBoundingClientRect();
    const radius = r.width / 2;
    const vx = (e.clientX - (r.left + radius)) / radius;
    const vy = (e.clientY - (r.top + radius)) / radius;
    const len = Math.hypot(vx, vy);
    if (len < STICK_DEADZONE) {
      target.x = 0; target.y = 0;
    } else {
      // length ramps from 0 at the deadzone edge to 1 at STICK_FULL
      const m = Math.min(1, (len - STICK_DEADZONE) / (STICK_FULL - STICK_DEADZONE));
      target.x = (vx / len) * m;
      target.y = (vy / len) * m;
    }
    // Draw the knob following the finger, kept inside the circle
    const k = Math.min(1, len) / (len || 1) * radius * 0.58;
    knobEl.style.transform = `translate(calc(-50% + ${vx * k}px), calc(-50% + ${vy * k}px))`;
  }

  function reset() {
    target.x = 0; target.y = 0;
    knobEl.style.transform = 'translate(-50%, -50%)';
  }

  trackPress(stickEl, { start: update, move: update, end: reset });
}

makeStick(document.getElementById('stick'), document.getElementById('knob'), analog);           // move
makeStick(document.getElementById('aim-stick'), document.getElementById('aim-knob'), aim);      // shoot

// Tapping the canvas replaces Enter (start screens) and R (restart); the name is typed via a prompt
function promptForName() {
  const input = window.prompt('Enter your name for the leaderboard (max 10 characters):', playerName);
  if (input === null) { handleNameInput({ code: 'Escape', key: 'Escape' }); return; }
  playerName = input.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, MAX_NAME_LENGTH);
  handleNameInput({ code: 'Enter', key: 'Enter' });
}

// Mouse shooting: hold the left button to fire toward the cursor
function trackMouse(e) {
  const r = canvas.getBoundingClientRect();
  // convert from screen pixels to game coordinates (the canvas may be scaled and has a border)
  mouseAim.x = (e.clientX - r.left - canvas.clientLeft) * canvas.width / canvas.clientWidth;
  mouseAim.y = (e.clientY - r.top - canvas.clientTop) * canvas.height / canvas.clientHeight;
}
window.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') trackMouse(e); });
window.addEventListener('pointerup', e => { if (e.pointerType === 'mouse' && e.button === 0) mouseAim.down = false; });
window.addEventListener('blur', () => { mouseAim.down = false; });

canvas.addEventListener('pointerdown', e => {
  e.preventDefault();
  // Only a click made during play starts firing (not the clicks that leave the start screens)
  if (e.pointerType === 'mouse' && e.button === 0 && started && !gameOver) {
    trackMouse(e);
    mouseAim.down = true;
  }
  if (!started) sendKey('keydown', 'Enter');
  else if (gameOver && scoreState === 'name') { if (touchUI) promptForName(); }
  else if (gameOver && scoreState === 'board') sendKey('keydown', 'KeyR');
});

// Fullscreen button. (iPhone Safari has no fullscreen API for web pages: the button is hidden there;
// "Add to Home Screen" gives a fullscreen app instead.)
const fsBtn = document.getElementById('fs-btn');
const fsRoot = document.documentElement;
const fsRequest = fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen;
const fsExit = document.exitFullscreen || document.webkitExitFullscreen;
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;

if (!fsRequest) {
  fsBtn.style.display = 'none';
} else {
  fsBtn.addEventListener('click', () => {
    try {
      const result = fsElement() ? fsExit.call(document) : fsRequest.call(fsRoot);
      if (result && result.catch) result.catch(() => { /* refused by the browser: ignore */ });
    } catch (err) { /* fullscreen not allowed here */ }
  });
  const onFsChange = () => {
    fsBtn.innerHTML = fsElement() ? '&#10005;' : '&#9974;'; // X while fullscreen, expand icon otherwise
    setTimeout(fitCanvas, 100); // re-fit the canvas to the new screen size
  };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
}

// Scale the canvas to fit the screen, leaving room for the on-screen buttons
function fitCanvas() {
  let availW = window.innerWidth - 8;
  let availH = window.innerHeight - 8;
  if (touchUI) {
    if (window.innerHeight > window.innerWidth) {
      availH -= document.getElementById('pad-right').offsetHeight + 24; // portrait: pads go underneath
    } else {
      availW -= document.getElementById('pad-left').offsetWidth + document.getElementById('pad-right').offsetWidth + 32;
    }
  } else {
    availH -= 40; // room for the hint line
  }
  const scale = Math.max(0.2, Math.min(availW / canvas.width, availH / canvas.height, touchUI ? 3 : 1));
  canvas.style.width = Math.floor(canvas.width * scale) + 'px';
  canvas.style.height = Math.floor(canvas.height * scale) + 'px';
}
window.addEventListener('resize', fitCanvas);
window.addEventListener('orientationchange', () => setTimeout(fitCanvas, 100));
fitCanvas();

// --- Loop ---
let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  update(dt);
  updateDrone();
  draw();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
